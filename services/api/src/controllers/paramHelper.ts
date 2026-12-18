import type { Request } from 'express';

export function getRouteParam(req: Request, name: string): string {
  const val = req.params[name];
  if (Array.isArray(val)) {
    return val[0] ?? '';
  }
  return val ?? '';
}
