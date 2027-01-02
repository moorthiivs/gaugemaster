import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsOptional, IsEmail, IsUUID } from 'class-validator';

export class CreateCompanyDto {
    @ApiProperty({
        description: 'The name of the company',
        example: 'Company Name',
    })
    @IsString()
    companyName: string;

    @ApiProperty({
        description: 'Company size (e.g., 0-10 employees, 11-50 employees)',
        example: '0-10 employees',
        required: false,
    })
    @IsOptional()
    @IsString()
    companySize?: string;

    @ApiProperty({
        description: 'Industry type (e.g., Manufacturing, Healthcare)',
        example: 'Manufacturing',
        required: false,
    })
    @IsOptional()
    @IsString()
    industry?: string;

    @ApiProperty({
        description: 'Ignored: the company is always registered for the logged-in user',
        required: false,
    })
    @IsOptional()
    @IsUUID()
    registeredUserId?: string;

    @ApiProperty({
        description: 'Ignored: the email of the logged-in user is used',
        required: false,
    })
    @IsOptional()
    @IsEmail()
    registeredEmail?: string;

    @ApiProperty({
        description: 'Role of the registered user in the company',
        example: 'Admin',
    })
    @IsString()
    role: string;
}
