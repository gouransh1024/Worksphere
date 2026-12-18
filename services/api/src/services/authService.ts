import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { AppConfig } from '../config/env.js';
import { ConflictError, ForbiddenError, UnauthorizedError, ValidationError } from '../domain/errors.js';
import type { UserRole } from '../domain/roles.js';
import type { EmailProvider } from '../infra/providers.js';
import type { AuthRepository } from '../repositories/authRepository.js';
import type { WorkspaceRepository } from '../repositories/workspaceRepository.js';

export interface AuthSessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  user: {
    userId: string;
    orgId: string;
    role: UserRole;
    email: string;
    fullName: string;
  };
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export class AuthService {
  constructor(
    private readonly authRepo: AuthRepository,
    private readonly workspaceRepo: WorkspaceRepository,
    private readonly emailProvider: EmailProvider,
    private readonly config: AppConfig,
  ) {}

  public async registerOrganisation(params: {
    orgName: string;
    orgSlug: string;
    email: string;
    password: string;
    fullName: string;
    requestId: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<AuthSessionTokens> {
    const existing = await this.authRepo.findUserMembershipByEmail(params.email);
    if (existing.length > 0) {
      throw new ConflictError('An account with this email already exists');
    }

    const passwordHash = await bcrypt.hash(params.password, 10);
    let created: { orgId: string; userId: string; role: UserRole };
    try {
      created = await this.authRepo.createOrganisationWithOwner({
        orgName: params.orgName,
        orgSlug: params.orgSlug.toLowerCase(),
        email: params.email,
        passwordHash,
        fullName: params.fullName,
      });
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('unique')) {
        throw new ConflictError('Organisation slug or email is already taken');
      }
      throw err;
    }

    await this.workspaceRepo.insertAuditLog({
      orgId: created.orgId,
      actorId: created.userId,
      actorRole: created.role,
      action: 'org.registered',
      resourceType: 'organisation',
      resourceId: created.orgId,
      requestId: params.requestId,
      ipAddress: params.ipAddress ?? null,
    });

    return this.issueSession({
      userId: created.userId,
      orgId: created.orgId,
      role: created.role,
      email: params.email.toLowerCase(),
      fullName: params.fullName,
      ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
      ...(params.ipAddress !== undefined ? { ipAddress: params.ipAddress } : {}),
    });
  }

  public async login(params: {
    email: string;
    password: string;
    orgSlug?: string;
    requestId: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<AuthSessionTokens> {
    const memberships = await this.authRepo.findUserMembershipByEmail(
      params.email,
      params.orgSlug,
    );
    const membership = memberships[0];
    if (!membership) {
      throw new UnauthorizedError('Invalid email or password');
    }

    if (!membership.isActive || membership.membershipStatus !== 'active') {
      throw new ForbiddenError('Account or organisation membership is inactive');
    }

    const passwordMatches = await bcrypt.compare(params.password, membership.passwordHash);
    if (!passwordMatches) {
      throw new UnauthorizedError('Invalid email or password');
    }

    await this.workspaceRepo.insertAuditLog({
      orgId: membership.orgId,
      actorId: membership.userId,
      actorRole: membership.role,
      action: 'auth.login',
      resourceType: 'session',
      resourceId: membership.userId,
      requestId: params.requestId,
      ipAddress: params.ipAddress ?? null,
    });

    return this.issueSession({
      userId: membership.userId,
      orgId: membership.orgId,
      role: membership.role,
      email: membership.email,
      fullName: membership.fullName,
      ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
      ...(params.ipAddress !== undefined ? { ipAddress: params.ipAddress } : {}),
    });
  }

  public async refreshSession(params: {
    refreshToken: string;
    requestId: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<AuthSessionTokens> {
    const tokenHash = sha256(params.refreshToken);
    const existing = await this.authRepo.findRefreshTokenByHash(tokenHash);
    if (!existing) {
      throw new UnauthorizedError('Invalid refresh token');
    }

    if (existing.revokedAt !== null) {
      // Reuse detection: revoke the entire token family immediately!
      await this.authRepo.revokeTokenFamily(existing.familyId, 'reuse_detected');
      throw new UnauthorizedError('Refresh token reuse detected; session family revoked');
    }

    if (existing.expiresAt.getTime() < Date.now()) {
      await this.authRepo.revokeTokenFamily(existing.familyId, 'expired');
      throw new UnauthorizedError('Refresh token expired');
    }

    const membership = await this.authRepo.findMembershipByUserAndOrg(
      existing.userId,
      existing.orgId,
    );
    if (!membership || !membership.isActive || membership.membershipStatus !== 'active') {
      await this.authRepo.revokeTokenFamily(existing.familyId, 'membership_inactive');
      throw new UnauthorizedError('Membership inactive');
    }

    const newRawRefreshToken = randomBytes(48).toString('hex');
    const newExpiresAt = new Date(
      Date.now() + this.config.JWT_REFRESH_TTL_DAYS * 86_400_000,
    );

    await this.authRepo.rotateRefreshToken({
      oldTokenId: existing.id,
      userId: membership.userId,
      orgId: membership.orgId,
      newTokenHash: sha256(newRawRefreshToken),
      familyId: existing.familyId,
      expiresAt: newExpiresAt,
      ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
      ...(params.ipAddress !== undefined ? { ipAddress: params.ipAddress } : {}),
    });

    const accessToken = this.signAccessToken({
      userId: membership.userId,
      orgId: membership.orgId,
      role: membership.role,
    });

    return {
      accessToken,
      refreshToken: newRawRefreshToken,
      expiresIn: this.config.JWT_ACCESS_TTL,
      user: {
        userId: membership.userId,
        orgId: membership.orgId,
        role: membership.role,
        email: membership.email,
        fullName: membership.fullName,
      },
    };
  }

  public async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const existing = await this.authRepo.findRefreshTokenByHash(sha256(refreshToken));
    if (existing) {
      await this.authRepo.revokeTokenFamily(existing.familyId, 'user_logout');
    }
  }

  public async createInvitation(params: {
    orgId: string;
    email: string;
    role: Exclude<UserRole, 'platform_admin'>;
    invitedByUserId: string;
    actorRole: UserRole;
    requestId: string;
  }) {
    const rawToken = randomBytes(32).toString('hex');
    const invitation = await this.authRepo.createInvitation({
      orgId: params.orgId,
      email: params.email,
      role: params.role,
      tokenHash: sha256(rawToken),
      invitedByUserId: params.invitedByUserId,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });

    await this.emailProvider.send({
      to: params.email,
      subject: 'You are invited to WorkSphere',
      body: `Accept your WorkSphere invitation using token: ${rawToken}`,
      metadata: { orgId: params.orgId, invitationId: invitation.id },
    });

    await this.workspaceRepo.insertAuditLog({
      orgId: params.orgId,
      actorId: params.invitedByUserId,
      actorRole: params.actorRole,
      action: 'invitation.created',
      resourceType: 'invitation',
      resourceId: invitation.id,
      requestId: params.requestId,
      metadata: { role: params.role },
    });

    return {
      invitation: {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
      },
      // Returned in sandbox mode / API response for onboarding flow verification
      inviteToken: rawToken,
    };
  }

  public async acceptInvitation(params: {
    token: string;
    fullName: string;
    password: string;
    requestId: string;
  }): Promise<AuthSessionTokens> {
    const passwordHash = await bcrypt.hash(params.password, 10);
    let accepted: { orgId: string; userId: string; role: UserRole };
    try {
      accepted = await this.authRepo.acceptInvitation({
        tokenHash: sha256(params.token),
        fullName: params.fullName,
        passwordHash,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'INVALID_OR_EXPIRED_INVITATION') {
        throw new ValidationError('Invitation token is invalid or expired');
      }
      throw err;
    }

    const membership = await this.authRepo.findMembershipByUserAndOrg(
      accepted.userId,
      accepted.orgId,
    );
    if (!membership) {
      throw new UnauthorizedError('Failed to resolve accepted membership');
    }

    await this.workspaceRepo.insertAuditLog({
      orgId: membership.orgId,
      actorId: membership.userId,
      actorRole: membership.role,
      action: 'invitation.accepted',
      resourceType: 'membership',
      resourceId: membership.userId,
      requestId: params.requestId,
    });

    return this.issueSession({
      userId: membership.userId,
      orgId: membership.orgId,
      role: membership.role,
      email: membership.email,
      fullName: membership.fullName,
    });
  }

  private signAccessToken(params: {
    userId: string;
    orgId: string;
    role: UserRole;
  }): string {
    return jwt.sign(
      {
        sub: params.userId,
        orgId: params.orgId,
        role: params.role,
        type: 'access',
      },
      this.config.JWT_ACCESS_SECRET,
      { expiresIn: this.config.JWT_ACCESS_TTL as NonNullable<jwt.SignOptions['expiresIn']> },
    );
  }

  private async issueSession(params: {
    userId: string;
    orgId: string;
    role: UserRole;
    email: string;
    fullName: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<AuthSessionTokens> {
    const accessToken = this.signAccessToken({
      userId: params.userId,
      orgId: params.orgId,
      role: params.role,
    });
    const refreshToken = randomBytes(48).toString('hex');
    const familyId = randomUUID();
    const expiresAt = new Date(
      Date.now() + this.config.JWT_REFRESH_TTL_DAYS * 86_400_000,
    );

    await this.authRepo.storeRefreshToken({
      userId: params.userId,
      orgId: params.orgId,
      tokenHash: sha256(refreshToken),
      familyId,
      expiresAt,
      ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
      ...(params.ipAddress !== undefined ? { ipAddress: params.ipAddress } : {}),
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: this.config.JWT_ACCESS_TTL,
      user: {
        userId: params.userId,
        orgId: params.orgId,
        role: params.role,
        email: params.email,
        fullName: params.fullName,
      },
    };
  }
}
