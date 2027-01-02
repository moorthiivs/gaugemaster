import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsOptional, IsIn, IsDateString, IsEmail, IsNotEmpty, MinLength } from 'class-validator';
import { MIN_PASSWORD_LENGTH, normalizeEmail } from '../../common/account';

export class UpdateCompanyAccessDto {
  @ApiProperty({ description: 'Access status', enum: ['enabled', 'disabled', 'time_limited'] })
  @IsString()
  @IsIn(['enabled', 'disabled', 'time_limited'])
  accessStatus: string;

  @ApiProperty({ description: 'Access start date (ISO string)', required: false })
  @IsOptional()
  @IsDateString()
  accessStartDate?: string;

  @ApiProperty({ description: 'Access expiry date (ISO string)', required: false })
  @IsOptional()
  @IsDateString()
  accessExpiryDate?: string;
}

export class UpdateCompanyDto {
  @ApiProperty({ description: 'Company name', required: false })
  @IsOptional()
  @IsString()
  companyName?: string;

  @ApiProperty({ description: 'Industry', required: false })
  @IsOptional()
  @IsString()
  industry?: string;

  @ApiProperty({ description: 'Company size', required: false })
  @IsOptional()
  @IsString()
  companySize?: string;
}

export class DeleteCompanyDto {
  @ApiProperty({ description: 'Company name typed for confirmation' })
  @IsString()
  confirmationName: string;
}

export class CreateCompanyByAdminDto {
  @ApiProperty({ description: 'Company name' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Company name is required' })
  companyName: string;

  @ApiProperty({ description: 'Email of the first admin; must not be used by any other account' })
  @Transform(({ value }) => (typeof value === 'string' ? normalizeEmail(value) : value))
  @IsEmail({}, { message: 'Enter a valid email address' })
  registeredEmail: string;

  @ApiProperty({ description: 'Company size', required: false })
  @IsOptional()
  @IsString()
  companySize?: string;

  @ApiProperty({ description: 'Industry', required: false })
  @IsOptional()
  @IsString()
  industry?: string;

  @ApiProperty({ description: 'Initial admin user name', required: false })
  @IsOptional()
  @IsString()
  adminName?: string;

  @ApiProperty({ description: 'Initial admin user password', minLength: MIN_PASSWORD_LENGTH })
  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH, {
    message: `A password of at least ${MIN_PASSWORD_LENGTH} characters is required`,
  })
  adminPassword: string;

  @ApiProperty({ description: 'Access status', enum: ['enabled', 'disabled', 'time_limited'], required: false })
  @IsOptional()
  @IsIn(['enabled', 'disabled', 'time_limited'])
  accessStatus?: string;

  @ApiProperty({ description: 'Access expiry date (ISO string)', required: false })
  @IsOptional()
  @IsDateString()
  accessExpiryDate?: string;
}
