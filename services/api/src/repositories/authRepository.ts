import type { Pool } from 'pg';
import { type DbQueryable, withTransaction } from '../db/pool.js';
import type { UserRole } from '../domain/roles.js';

export interface UserWithMembership {
  userId: string;
  email: string;
  passwordHash: string;
  fullName: string;
  isPlatformAdmin: boolean;
  isActive: boolean;
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: UserRole;
  membershipStatus: string;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  orgId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  replacedByTokenId: string | null;
}

export interface InvitationRecord {
  id: string;
  orgId: string;
  email: string;
  role: Exclude<UserRole, 'platform_admin'>;
  tokenHash: string;
  invitedByUserId: string;
  status: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
}

export class AuthRepository {
  constructor(private readonly pool: Pool) {}

  public async createOrganisationWithOwner(params: {
    orgName: string;
    orgSlug: string;
    email: string;
    passwordHash: string;
    fullName: string;
  }): Promise<{ orgId: string; userId: string; role: UserRole }> {
    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query<{ id: string }>(
        `INSERT INTO organisations (name, slug, plan)
         VALUES ($1, $2, 'free')
         RETURNING id`,
        [params.orgName, params.orgSlug],
      );
      const orgId = orgRes.rows[0]!.id;

      const userRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, full_name, is_platform_admin)
         VALUES ($1, $2, $3, FALSE)
         RETURNING id`,
        [params.email.toLowerCase(), params.passwordHash, params.fullName],
      );
      const userId = userRes.rows[0]!.id;

      await client.query(
        `INSERT INTO memberships (org_id, user_id, role, status)
         VALUES ($1, $2, 'org_owner', 'active')`,
        [orgId, userId],
      );

      return { orgId, userId, role: 'org_owner' };
    });
  }

  public async findUserMembershipByEmail(
    email: string,
    orgSlug?: string,
  ): Promise<UserWithMembership[]> {
    const values: unknown[] = [email.toLowerCase()];
    const orgFilter = orgSlug ? 'AND o.slug = $2' : '';
    if (orgSlug) values.push(orgSlug);

    const res = await this.pool.query<{
      user_id: string;
      email: string;
      password_hash: string;
      full_name: string;
      is_platform_admin: boolean;
      is_active: boolean;
      org_id: string;
      org_name: string;
      org_slug: string;
      role: UserRole;
      membership_status: string;
    }>(
      `SELECT u.id AS user_id, u.email, u.password_hash, u.full_name, u.is_platform_admin, u.is_active,
              o.id AS org_id, o.name AS org_name, o.slug AS org_slug,
              m.role, m.status AS membership_status
       FROM users u
       INNER JOIN memberships m ON m.user_id = u.id
       INNER JOIN organisations o ON o.id = m.org_id
       WHERE LOWER(u.email) = $1
         AND o.deleted_at IS NULL
         ${orgFilter}
       ORDER BY m.created_at ASC`,
      values,
    );

    return res.rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      passwordHash: r.password_hash,
      fullName: r.full_name,
      isPlatformAdmin: r.is_platform_admin,
      isActive: r.is_active,
      orgId: r.org_id,
      orgName: r.org_name,
      orgSlug: r.org_slug,
      role: r.role,
      membershipStatus: r.membership_status,
    }));
  }

  public async findMembershipByUserAndOrg(
    userId: string,
    orgId: string,
  ): Promise<UserWithMembership | null> {
    const res = await this.pool.query<{
      user_id: string;
      email: string;
      password_hash: string;
      full_name: string;
      is_platform_admin: boolean;
      is_active: boolean;
      org_id: string;
      org_name: string;
      org_slug: string;
      role: UserRole;
      membership_status: string;
    }>(
      `SELECT u.id AS user_id, u.email, u.password_hash, u.full_name, u.is_platform_admin, u.is_active,
              o.id AS org_id, o.name AS org_name, o.slug AS org_slug,
              m.role, m.status AS membership_status
       FROM users u
       INNER JOIN memberships m ON m.user_id = u.id
       INNER JOIN organisations o ON o.id = m.org_id
       WHERE u.id = $1 AND m.org_id = $2 AND o.deleted_at IS NULL`,
      [userId, orgId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      userId: r.user_id,
      email: r.email,
      passwordHash: r.password_hash,
      fullName: r.full_name,
      isPlatformAdmin: r.is_platform_admin,
      isActive: r.is_active,
      orgId: r.org_id,
      orgName: r.org_name,
      orgSlug: r.org_slug,
      role: r.role,
      membershipStatus: r.membership_status,
    };
  }

  public async storeRefreshToken(
    params: {
      userId: string;
      orgId: string;
      tokenHash: string;
      familyId: string;
      expiresAt: Date;
      userAgent?: string;
      ipAddress?: string;
    },
    db: DbQueryable = this.pool,
  ): Promise<string> {
    const res = await db.query<{ id: string }>(
      `INSERT INTO refresh_tokens (user_id, org_id, token_hash, family_id, expires_at, user_agent, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        params.userId,
        params.orgId,
        params.tokenHash,
        params.familyId,
        params.expiresAt,
        params.userAgent ?? null,
        params.ipAddress ?? null,
      ],
    );
    return res.rows[0]!.id;
  }

  public async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      org_id: string;
      token_hash: string;
      family_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      revoked_reason: string | null;
      replaced_by_token_id: string | null;
    }>(
      `SELECT id, user_id, org_id, token_hash, family_id, expires_at,
              revoked_at, revoked_reason, replaced_by_token_id
       FROM refresh_tokens
       WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      orgId: row.org_id,
      tokenHash: row.token_hash,
      familyId: row.family_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      revokedReason: row.revoked_reason,
      replacedByTokenId: row.replaced_by_token_id,
    };
  }

  public async rotateRefreshToken(params: {
    oldTokenId: string;
    userId: string;
    orgId: string;
    newTokenHash: string;
    familyId: string;
    expiresAt: Date;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<string> {
    return withTransaction(this.pool, async (client) => {
      const newId = await this.storeRefreshToken(
        {
          userId: params.userId,
          orgId: params.orgId,
          tokenHash: params.newTokenHash,
          familyId: params.familyId,
          expiresAt: params.expiresAt,
          ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
          ...(params.ipAddress !== undefined ? { ipAddress: params.ipAddress } : {}),
        },
        client,
      );

      await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = NOW(), revoked_reason = 'rotated', replaced_by_token_id = $2
         WHERE id = $1`,
        [params.oldTokenId, newId],
      );

      return newId;
    });
  }

  public async revokeTokenFamily(familyId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE refresh_tokens
       SET revoked_at = NOW(), revoked_reason = $2
       WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, reason],
    );
  }

  public async createInvitation(params: {
    orgId: string;
    email: string;
    role: Exclude<UserRole, 'platform_admin'>;
    tokenHash: string;
    invitedByUserId: string;
    expiresAt: Date;
  }): Promise<InvitationRecord> {
    const res = await this.pool.query<{
      id: string;
      org_id: string;
      email: string;
      role: Exclude<UserRole, 'platform_admin'>;
      token_hash: string;
      invited_by_user_id: string;
      status: string;
      expires_at: Date;
      accepted_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO invitations (org_id, email, role, token_hash, invited_by_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, org_id, email, role, token_hash, invited_by_user_id, status, expires_at, accepted_at, created_at`,
      [
        params.orgId,
        params.email.toLowerCase(),
        params.role,
        params.tokenHash,
        params.invitedByUserId,
        params.expiresAt,
      ],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      orgId: r.org_id,
      email: r.email,
      role: r.role,
      tokenHash: r.token_hash,
      invitedByUserId: r.invited_by_user_id,
      status: r.status,
      expiresAt: r.expires_at,
      acceptedAt: r.accepted_at,
      createdAt: r.created_at,
    };
  }

  public async listInvitations(orgId: string): Promise<InvitationRecord[]> {
    const res = await this.pool.query<{
      id: string;
      org_id: string;
      email: string;
      role: Exclude<UserRole, 'platform_admin'>;
      token_hash: string;
      invited_by_user_id: string;
      status: string;
      expires_at: Date;
      accepted_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, org_id, email, role, token_hash, invited_by_user_id, status, expires_at, accepted_at, created_at
       FROM invitations
       WHERE org_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      email: r.email,
      role: r.role,
      tokenHash: r.token_hash,
      invitedByUserId: r.invited_by_user_id,
      status: r.status,
      expiresAt: r.expires_at,
      acceptedAt: r.accepted_at,
      createdAt: r.created_at,
    }));
  }

  public async acceptInvitation(params: {
    tokenHash: string;
    fullName: string;
    passwordHash: string;
  }): Promise<{ orgId: string; userId: string; role: UserRole }> {
    return withTransaction(this.pool, async (client) => {
      const invRes = await client.query<{
        id: string;
        org_id: string;
        email: string;
        role: UserRole;
        status: string;
        expires_at: Date;
      }>(
        `SELECT id, org_id, email, role, status, expires_at
         FROM invitations
         WHERE token_hash = $1
         FOR UPDATE`,
        [params.tokenHash],
      );
      const inv = invRes.rows[0];
      if (!inv || inv.status !== 'pending' || inv.expires_at.getTime() < Date.now()) {
        throw new Error('INVALID_OR_EXPIRED_INVITATION');
      }

      const existingUser = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [inv.email.toLowerCase()],
      );

      let userId: string;
      if (existingUser.rows[0]) {
        userId = existingUser.rows[0].id;
      } else {
        const createdUser = await client.query<{ id: string }>(
          `INSERT INTO users (email, password_hash, full_name)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [inv.email.toLowerCase(), params.passwordHash, params.fullName],
        );
        userId = createdUser.rows[0]!.id;
      }

      await client.query(
        `INSERT INTO memberships (org_id, user_id, role, status)
         VALUES ($1, $2, $3, 'active')
         ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active'`,
        [inv.org_id, userId, inv.role],
      );

      await client.query(
        `UPDATE invitations SET status = 'accepted', accepted_at = NOW() WHERE id = $1`,
        [inv.id],
      );

      return { orgId: inv.org_id, userId, role: inv.role };
    });
  }
}
