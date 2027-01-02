import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Patch,
  Delete,
  Query,
  Req,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { CreateUserDto } from '../dto/create-user.dto';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { assertSameCompany, resolveCompanyScope } from '../common/tenant';

@ApiTags('api/Users')
@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@Controller(['api/users', 'users'])
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @RequirePermission('users', 'view')
  async findAll(@Req() req: any, @Query('companyId') queryCompanyId?: string) {
    return this.usersService.findAll(resolveCompanyScope(req.user, queryCompanyId));
  }

  @Get(':id')
  @RequirePermission('users', 'view')
  async findOne(@Param('id') id: string, @Req() req: any) {
    const user = await this.usersService.findOne(id);
    assertSameCompany(req.user, user.companyId, 'Access denied to user outside your company');
    return user;
  }

  @Post('register')
  @RequirePermission('users', 'create')
  @ApiBody({ type: CreateUserDto })
  register(@Body() createUserDto: CreateUserDto, @Req() req: any) {
    const effectiveCompanyId = resolveCompanyScope(req.user, (createUserDto as any).companyId);
    return this.usersService.createUser({
      name: createUserDto.name,
      email: createUserDto.email,
      password: createUserDto.password,
      companyId: effectiveCompanyId,
    });
  }

  @Post()
  @RequirePermission('users', 'create')
  async createUser(
    @Body()
    body: {
      name: string;
      email: string;
      password?: string;
      roleId?: string;
      designation?: string;
      signature?: string;
      additionalEmails?: string[];
      companyId?: string;
    },
    @Req() req: any,
  ) {
    const effectiveCompanyId = resolveCompanyScope(req.user, body.companyId);
    return this.usersService.createUser({
      ...body,
      companyId: effectiveCompanyId,
    });
  }

  @Patch(':id')
  @RequirePermission('users', 'edit')
  async updateUser(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      email?: string;
      password?: string;
      roleId?: string;
      designation?: string;
      signature?: string;
      additionalEmails?: string[];
      companyId?: string;
    },
    @Req() req: any,
  ) {
    const targetUser = await this.usersService.findOne(id);
    assertSameCompany(req.user, targetUser.companyId, 'Cannot modify user outside your company');
    if (targetUser.isSuperAdmin && !req.user?.isSuperAdmin) {
      throw new ForbiddenException('Only a super admin can modify a super admin');
    }

    const payload = { ...body };
    if (!req.user?.isSuperAdmin) {
      delete (payload as any).isSuperAdmin;
      payload.companyId = req.user?.companyId;
    }
    return this.usersService.updateUser(id, payload);
  }

  @Delete(':id')
  @RequirePermission('users', 'delete')
  async removeUser(@Param('id') id: string, @Req() req: any) {
    const targetUser = await this.usersService.findOne(id);
    assertSameCompany(req.user, targetUser.companyId, 'Cannot delete user outside your company');
    return this.usersService.removeUser(id);
  }
}
