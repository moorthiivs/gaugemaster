import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { AllowWithoutCompany } from '../common/tenant.decorators';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { LoginDto } from '../dto/login.dto';
import { RefreshTokenDto } from 'src/dto/refresh-token.dto';

@ApiTags('api/auth')
@AllowWithoutCompany()
@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) { }

  /** Public endpoint — tells the frontend which auth options are available */
  @Post('login')
  @ApiOperation({ summary: 'Login with email and password' })
  @ApiResponse({ status: 200, description: 'Returns JWT tokens and user info' })
  async login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Refresh access and refresh tokens' })
  @ApiResponse({ status: 200, description: 'Returns refreshed JWT access and refresh tokens' })
  async refresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refreshToken(refreshTokenDto.refreshToken);
  }

  @Get('me')
  @UseGuards(AuthGuard('jwt'))
  @ApiOperation({ summary: 'Get current user profile and validate access token' })
  @ApiResponse({ status: 200, description: 'Returns authenticated user info' })
  async getMe(@Req() req: any) {
    return this.authService.getMe(req.user.userId || req.user.id);
  }

  @Post('logout')
  @UseGuards(AuthGuard('jwt'))
  @ApiOperation({ summary: 'Logout and clear session' })
  @ApiResponse({ status: 200, description: 'Session terminated' })
  async logout() {
    return { success: true, message: 'Logged out successfully' };
  }
}

