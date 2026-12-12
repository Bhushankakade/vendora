import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Language } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'priya@vendora.in' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'Password@123', minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiProperty({ example: 'Priya Sharma', minLength: 2 })
  @IsString()
  @MinLength(2)
  fullName!: string;

  @ApiPropertyOptional({ example: '+919822222222' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ enum: Language, default: Language.EN })
  @IsOptional()
  @IsEnum(Language)
  preferredLanguage?: Language;
}

export class LoginDto {
  @ApiProperty({ example: 'priya@vendora.in' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'Password@123' })
  @IsString()
  password!: string;
}

export class RefreshDto {
  @ApiProperty({ description: 'Opaque refresh token issued at login/register' })
  @IsString()
  refreshToken!: string;
}

export class RequestOtpDto {
  @ApiProperty({
    example: 'priya@vendora.in',
    description: 'Email address (sent via Mailpit/SMTP) or phone number',
  })
  @IsString()
  target!: string;
}

export class VerifyOtpDto {
  @ApiProperty({ example: 'priya@vendora.in' })
  @IsString()
  target!: string;

  @ApiProperty({ example: '482910' })
  @IsString()
  code!: string;
}

export class RequestPasswordResetDto {
  @ApiProperty({ example: 'priya@vendora.in' })
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'priya@vendora.in' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '482910' })
  @IsString()
  code!: string;

  @ApiProperty({ example: 'NewPassword@123', minLength: 8 })
  @IsString()
  @MinLength(8)
  newPassword!: string;
}
