import { ApiProperty } from '@nestjs/swagger';

/**
 * Standardized API Response Format
 * Ensures consistent response structure across all endpoints
 */
export class ApiResponseDto<T = any> {
  @ApiProperty({ description: 'Response status' })
  success: boolean;

  @ApiProperty({ description: 'Response data' })
  data?: T;

  @ApiProperty({ description: 'Error message if success is false' })
  message?: string;

  @ApiProperty({ description: 'HTTP status code' })
  statusCode: number;

  @ApiProperty({ description: 'Request timestamp' })
  timestamp: string;

  @ApiProperty({ description: 'Request path' })
  path: string;

  @ApiProperty({ description: 'API version' })
  version: string;

  constructor(partial: Partial<ApiResponseDto<T>> & Record<string, any>) {
    Object.assign(this, partial);
  }
}

/**
 * Error Response Format
 */
export class ErrorResponseDto extends ApiResponseDto {
  @ApiProperty({ description: 'Error code' })
  errorCode?: string;

  @ApiProperty({ description: 'Validation errors', required: false })
  validationErrors?: Array<{
    field: string;
    message: string;
    value?: any;
  }>;
}