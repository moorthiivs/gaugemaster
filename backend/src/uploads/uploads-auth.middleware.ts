import { Request, Response, NextFunction } from 'express';
import * as path from 'path';
import * as jwt from 'jsonwebtoken';

/**
 * Creates an Express middleware to protect the /uploads directory.
 * - Protects confidential calibration certificates, gauge diagrams, work instructions, and procedures.
 * - A file is only served to the company that owns it (`canAccess`).
 * - Enforces path-traversal protection.
 * - Allows public access only to /logos for company branding.
 * - Accepts JWT via Authorization header ('Bearer <token>') or ?token=<token> query parameter (for img/iframe/window.open).
 * - Enforces Content-Security-Policy: script-src 'none' to mitigate SVG stored XSS.
 */
export function createUploadsAuthMiddleware(
  canAccess: (userId: string, filePath: string) => Promise<boolean>,
  jwtSecretOverride?: string,
) {
  const uploadRoot = path.resolve(process.cwd(), 'uploads');

  return async (req: Request, res: Response, next: NextFunction) => {
    const rawPath = req.path || '/';

    // 1. Path traversal defense
    if (rawPath.includes('..') || rawPath.includes('\0')) {
      return res.status(400).json({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Invalid file path traversal detected.',
      });
    }

    const normalizedPath = path.normalize(rawPath).replace(/^(\.\.[\/\\])+/, '');
    const resolvedPath = path.resolve(uploadRoot, '.' + normalizedPath);

    // Verify file stays within uploads directory
    if (!resolvedPath.startsWith(uploadRoot)) {
      return res.status(403).json({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Access to the requested path is forbidden.',
      });
    }

    const posixPath = normalizedPath.replace(/\\/g, '/');

    // 2. Allow public access to company branding logos
    if (posixPath.startsWith('/logos/') || posixPath === '/logos') {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'none';");
      return next();
    }

    // 3. Protected assets: require valid JWT
    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    } else if (typeof req.query.token === 'string') {
      token = req.query.token.trim();
    }

    if (!token) {
      return res.status(401).json({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Authentication required to access protected files.',
      });
    }

    const configuredSecret = jwtSecretOverride || process.env.JWT_SECRET;
    if (!configuredSecret && process.env.NODE_ENV === 'production') {
      return res.status(500).json({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Server security configuration error: JWT_SECRET must be set in production.',
      });
    }

    const secret = configuredSecret || 'gaugemaster';

    let decoded: any;
    try {
      decoded = jwt.verify(token, secret);
    } catch {
      return res.status(401).json({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Invalid or expired authentication token for file access.',
      });
    }

    try {
      if (!(await canAccess(decoded.sub, '/uploads' + decodeURIComponent(posixPath)))) {
        return res.status(403).json({
          statusCode: 403,
          error: 'Forbidden',
          message: 'You do not have access to this file.',
        });
      }
      (req as any).user = decoded;

      // Add defensive security headers
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      res.setHeader('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'none'; object-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;");
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
