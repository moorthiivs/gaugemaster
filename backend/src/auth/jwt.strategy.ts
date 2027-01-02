import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/user.entity';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        configService: ConfigService,
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
    ) {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret && process.env.NODE_ENV === 'production') {
            throw new Error('SECURITY CONFIGURATION ERROR: JWT_SECRET must be defined in production environment!');
        }
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            ignoreExpiration: false,
            secretOrKey: secret || 'gaugemaster',
        });
    }

    /** The token only proves who the user is. Company, role and rights are read live from the database. */
    async validate(payload: any) {
        const user = await this.userRepository.findOne({
            where: { id: payload.sub },
            relations: ['role'],
        });
        if (!user) {
            throw new UnauthorizedException('User not found or account no longer active');
        }
        return {
            id: user.id,
            userId: user.id,
            email: user.email,
            name: user.name,
            isSuperAdmin: !!user.isSuperAdmin,
            role: user.isSuperAdmin ? 'SuperAdmin' : user.role?.name || payload.role,
            userRole: user.role ?? null,
            companyId: user.companyId ?? null,
            companyAccess: payload.companyAccess,
        };
    }
}
