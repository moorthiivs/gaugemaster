import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Company } from './entities/company.entity';

@Injectable()
export class CompanyService {
  constructor(
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
  ) { }

  /** Without a companyId (super admin only) every company is returned. */
  async findAll(companyId?: string): Promise<Company[]> {
    return this.companyRepository.find(companyId ? { where: { id: companyId } } : undefined);
  }
}
