import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { CompanyService } from './company.service';
import { ApiTags } from '@nestjs/swagger';
import { resolveCompanyScope } from '../common/tenant';

@ApiTags('api/company')
@Controller('api/company')
export class CompanyController {
  constructor(private readonly companyService: CompanyService) { }

  @Get()
  @UseGuards(AuthGuard('jwt'), PermissionsGuard)
  @RequirePermission('settings', 'view')
  async findAll(@Req() req: any) {
    return this.companyService.findAll(resolveCompanyScope(req.user));
  }
}
