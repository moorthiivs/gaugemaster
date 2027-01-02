import { Controller, Get, Post, Body, Param, Patch, Delete, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { CompanyService } from './company.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { ApiTags } from '@nestjs/swagger';
import { resolveCompanyScope } from '../common/tenant';
import { AllowWithoutCompany } from '../common/tenant.decorators';

@ApiTags('api/company')
@Controller('api/company')
export class CompanyController {
  constructor(private readonly companyService: CompanyService) { }

  /** Onboarding: the logged-in user registers their own company. */
  @Post('register')
  @AllowWithoutCompany()
  @UseGuards(AuthGuard('jwt'))
  create(@Body() createCompanyDto: CreateCompanyDto, @Req() req: any) {
    return this.companyService.create(createCompanyDto, req.user.userId);
  }

  @Get()
  @UseGuards(AuthGuard('jwt'), PermissionsGuard)
  @RequirePermission('settings', 'view')
  async findAll(@Req() req: any) {
    return this.companyService.findAll(resolveCompanyScope(req.user));
  }
}
