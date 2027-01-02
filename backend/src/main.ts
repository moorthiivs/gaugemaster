import * as dotenv from 'dotenv';
dotenv.config();

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { join } from 'path';
import * as express from 'express';
import compression from 'compression';
import type { Request, Response, NextFunction } from 'express';
import { DataSource } from 'typeorm';
import { createUploadsAuthMiddleware } from './uploads/uploads-auth.middleware';
import { createUploadAccessCheck } from './uploads/upload-access';
import { MulterExceptionFilter } from './common/filters/multer-exception.filter';

// Set process timezone to UTC to ensure correct database date parsing
process.env.TZ = 'UTC';

async function bootstrap() { 
  const app = await NestFactory.create(AppModule);

  // Essential HTTP Security Headers (Anti-Clickjacking, MIME Sniffing, HSTS)
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  // Enable HTTP response compression (gzip / deflate) for payloads >= 1KB
  app.use(
    compression({
      threshold: 1024,
    }),
  );


  app.use((req: Request, res: Response, next: NextFunction) => {
    const rawEncoding = req.headers['content-encoding'];
    if (rawEncoding) {
      const encodingStr = Array.isArray(rawEncoding) ? rawEncoding.join(',') : String(rawEncoding);
      if (/\bbr\b|brotli/i.test(encodingStr)) {
        return res.status(415).json({
          statusCode: 415,
          error: 'Unsupported Media Type',
          message: 'Brotli request content-encoding is not permitted for security compliance.',
        });
      }
    }
    next();
  });

  // Increase payload limit for bulk uploads and multimodal certificate processing
  app.use(express.json({ limit: '60mb' }));
  app.use(express.urlencoded({ limit: '60mb', extended: true }));

  // Global exception filter for file upload limits & multer errors
  app.useGlobalFilters(new MulterExceptionFilter());

  // Global DTO input validation & sanitization
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidUnknownValues: false,
    }),
  );

  // Enable CORS
  const allowedOrigins = [
    'https://gaugemaster.iviewsense.com',
    'https://atindia.iviewsense.com',
    'http://localhost:8080',
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:5000',
    ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
  ];

  app.enableCors({
    origin: (origin, callback) => {
      // Allow same-origin, curl, server-to-server requests with no origin header
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
  });

  // Serve frontend static files
  app.use(express.static(join(__dirname, 'public')));
  // Secure static file serving for uploads (protecting certificates, diagrams, instructions)
  const uploadsAuthMiddleware = createUploadsAuthMiddleware(createUploadAccessCheck(app.get(DataSource)));
  app.use('/uploads', uploadsAuthMiddleware, express.static(join(process.cwd(), 'uploads')));

  // SPA fallback for non-API routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      return next();
    }
    res.sendFile(join(__dirname, 'public', 'index.html'));
  });

  // Swagger setup: enabled in non-production or when explicitly enabled
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true') {
    const config = new DocumentBuilder()
      .setTitle('Instrument Tracker API')
      .setDescription('API documentation')
      .setVersion('1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api-docs', app, document);
  }

  await app.listen(process.env.PORT || 5000);
}

bootstrap();
