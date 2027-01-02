import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RolesService } from './roles.service';
import { RolePermissions } from './role.entity';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { TenantRecord } from '../common/tenant.decorators';
import { Role } from './role.entity';

@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@Controller(['api/roles', 'roles'])
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  async findAll(@Query('companyId') queryCompanyId?: string, @Req() req?: any) {
    const user = req?.user || {};
    const effectiveCompanyId = user.isSuperAdmin ? (queryCompanyId || user.companyId) : user.companyId;
    return this.rolesService.findAll(effectiveCompanyId);
  }

  @Get(':id')
  @TenantRecord(Role, { allowShared: true })
  async findOne(@Param('id') id: string) {
    return this.rolesService.findOne(id);
  }

  @Post()
  @RequirePermission('users', 'create')
  async create(
    @Body()
    body: {
      name: string;
      description?: string;
      permissions: RolePermissions;
      companyId?: string;
    },
    @Req() req: any,
  ) {
    const user = req.user || {};
    const effectiveCompanyId = user.isSuperAdmin ? (body.companyId || user.companyId) : user.companyId;
    return this.rolesService.create({
      ...body,
      companyId: effectiveCompanyId,
    });
  }

  // System roles may be edited: the service then makes a private copy for the company
  @Patch(':id')
  @TenantRecord(Role, { allowShared: true })
  @RequirePermission('users', 'edit')
  async update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      description?: string;
      permissions?: RolePermissions;
      companyId?: string;
    },
    @Req() req: any,
  ) {
    const existing = await this.rolesService.findOne(id);
    const user = req.user || {};
    const effectiveCompanyId = user.isSuperAdmin ? (body.companyId || existing.companyId) : user.companyId;
    return this.rolesService.update(id, {
      ...body,
      companyId: effectiveCompanyId,
    });
  }

  @Delete(':id')
  @TenantRecord(Role)
  @RequirePermission('users', 'delete')
  async remove(@Param('id') id: string) {
    return this.rolesService.remove(id);
  }
}
