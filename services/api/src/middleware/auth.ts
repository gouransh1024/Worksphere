import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getConfig } from '../config/env.js';
import type { DbQueryable } from '../db/pool.js';
import { ForbiddenError, UnauthorizedError } from '../domain/errors.js';
import { hasPermission, type Permission } from '../domain/rbac.js';
import type { UserRole } from '../domain/roles.js';

export interface AuthContext {
  userId: string;
  orgId: string;
  role: UserRole;
  email: string;
  fullName: string;
  isPlatformAdmin: boolean;
}

export interface AccessTokenPayload {
  sub: string;
  orgId: string;
  role: UserRole;
  type: 'access';
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function createAuthenticateMiddleware(db: DbQueryable) {
  return async function authenticate(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const authHeader = req.header('authorization');
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedError('Missing or invalid Authorization header');
      }

      const token = authHeader.slice('Bearer '.length).trim();
      const config = getConfig();

      let decoded: AccessTokenPayload;
      try {
        decoded = jwt.verify(token, config.JWT_ACCESS_SECRET) as AccessTokenPayload;
      } catch {
        throw new UnauthorizedError('Invalid or expired access token');
      }

      if (decoded.type !== 'access' || !decoded.sub || !decoded.orgId) {
        throw new UnauthorizedError('Invalid token claims');
      }

      const membershipResult = await db.query<{
        user_id: string;
        org_id: string;
        role: UserRole;
        email: string;
        full_name: string;
        is_platform_admin: boolean;
      }>(
        `SELECT m.user_id, m.org_id, m.role, u.email, u.full_name, u.is_platform_admin
         FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         INNER JOIN organisations o ON o.id = m.org_id
         WHERE m.user_id = $1
           AND m.org_id = $2
           AND m.status = 'active'
           AND u.is_active = TRUE
           AND o.deleted_at IS NULL`,
        [decoded.sub, decoded.orgId],
      );

      const row = membershipResult.rows[0];
      if (!row) {
        throw new UnauthorizedError('Active organisation membership not found');
      }

      req.auth = {
        userId: row.user_id,
        orgId: row.org_id,
        role: row.role,
        email: row.email,
        fullName: row.full_name,
        isPlatformAdmin: row.is_platform_admin,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError());
      return;
    }
    if (!hasPermission(req.auth.role, permission)) {
      next(
        new ForbiddenError(
          `Role "${req.auth.role}" lacks required permission "${permission}"`,
        ),
      );
      return;
    }
    next();
  };
}

/**
 * Enforces that any explicit orgId parameter in route/body matches the authenticated tenant
 * unless the caller is a platform_admin.
 */
export function requireTenantMatch(paramName = 'orgId') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError());
      return;
    }
    const targetOrgId = req.params[paramName];
    if (
      targetOrgId &&
      targetOrgId !== req.auth.orgId &&
      !req.auth.isPlatformAdmin &&
      req.auth.role !== 'platform_admin'
    ) {
      next(new ForbiddenError('Cross-tenant resource access is prohibited'));
      return;
    }
    next();
  };
}
