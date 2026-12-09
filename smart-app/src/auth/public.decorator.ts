import { SetMetadata } from '@nestjs/common';

/**
 * Public decorator
 *
 * Mark routes as public (skip authentication)
 *
 * @example
 * @Public()
 * @Get('health')
 * getHealth() { ... }
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
