import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { UnauthorizedError } from '../domain/errors.js';
import type { AuthRepository } from '../repositories/authRepository.js';
import {
  acceptInvitationSchema,
  createInvitationSchema,
  loginSchema,
  registerOrgSchema,
} from '../schemas/apiSchemas.js';
import type { AuthService } from '../services/authService.js';

const REFRESH_COOKIE_NAME = 'worksphere_refresh_token';

function setRefreshCookie(res: Response, token: string, config: AppConfig): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: config.NODE_ENV === 'production' ? 'none' : 'lax',
    secure: config.NODE_ENV === 'production',
    maxAge: config.JWT_REFRESH_TTL_DAYS * 86_400_000,
    path: '/api/v1/auth',
  });
}

export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authRepo: AuthRepository,
    private readonly config: AppConfig,
  ) {}

  public register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = registerOrgSchema.parse(req.body);
      const userAgent = req.header('user-agent');
      const session = await this.authService.registerOrganisation({
        ...body,
        requestId: req.requestId,
        ...(userAgent ? { userAgent } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      });
      setRefreshCookie(res, session.refreshToken, this.config);
      res.status(201).json(session);
    } catch (error) {
      next(error);
    }
  };

  public login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = loginSchema.parse(req.body);
      const userAgent = req.header('user-agent');
      const session = await this.authService.login({
        email: body.email,
        password: body.password,
        ...(body.orgSlug !== undefined ? { orgSlug: body.orgSlug } : {}),
        requestId: req.requestId,
        ...(userAgent ? { userAgent } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      });
      setRefreshCookie(res, session.refreshToken, this.config);
      res.status(200).json(session);
    } catch (error) {
      next(error);
    }
  };

  public refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookieToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
      const bodyToken =
        typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
      const refreshToken = cookieToken ?? bodyToken;
      if (!refreshToken) {
        throw new UnauthorizedError('Missing refresh token');
      }

      const userAgent = req.header('user-agent');
      const session = await this.authService.refreshSession({
        refreshToken,
        requestId: req.requestId,
        ...(userAgent ? { userAgent } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      });
      setRefreshCookie(res, session.refreshToken, this.config);
      res.status(200).json(session);
    } catch (error) {
      next(error);
    }
  };

  public logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookieToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
      const bodyToken =
        typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
      await this.authService.logout(cookieToken ?? bodyToken);
      res.clearCookie(REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
      res.status(200).json({ loggedOut: true });
    } catch (error) {
      next(error);
    }
  };

  public me = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      res.status(200).json({ user: req.auth });
    } catch (error) {
      next(error);
    }
  };

  public createInvitation = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = createInvitationSchema.parse(req.body);
      const auth = req.auth!;
      const result = await this.authService.createInvitation({
        orgId: auth.orgId,
        email: body.email,
        role: body.role,
        invitedByUserId: auth.userId,
        actorRole: auth.role,
        requestId: req.requestId,
      });
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  };

  public listInvitations = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const invitations = await this.authRepo.listInvitations(req.auth!.orgId);
      res.status(200).json({ invitations });
    } catch (error) {
      next(error);
    }
  };

  public acceptInvitation = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = acceptInvitationSchema.parse(req.body);
      const session = await this.authService.acceptInvitation({
        ...body,
        requestId: req.requestId,
      });
      setRefreshCookie(res, session.refreshToken, this.config);
      res.status(200).json(session);
    } catch (error) {
      next(error);
    }
  };
}
