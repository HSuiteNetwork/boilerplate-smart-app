import { Controller, Get, Headers } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AccountTemplatesService, PublishedAccountTemplate } from './account-templates.service';
import { parseLedger } from './ledger.util';

@ApiTags('rules')
@Controller('rules/templates')
export class AccountTemplatesController {
  constructor(private readonly templates: AccountTemplatesService) {}

  @Get()
  @ApiOperation({
    summary:
      'List the onboarding account-rule templates (cluster: published by the app at boot, 503 until then; open mode: published on first call)',
  })
  @ApiHeader({ name: 'X-Ledger-Id', required: false, description: "Caller's ledger ('xrpl' default, or 'hedera') — names the native asset in each template" })
  @ApiResponse({ status: 200, description: 'Published account templates with on-chain ruleRefs' })
  @ApiResponse({ status: 503, description: 'Cluster mode: the gallery is not published yet' })
  async list(@Headers('x-ledger-id') ledger?: string): Promise<{ templates: PublishedAccountTemplate[] }> {
    // Resolve only: this runs for a customer, and publishing is the app's own
    // platform-paid write, made at boot (AccountTemplatesService.onApplicationBootstrap).
    return { templates: await this.templates.listPublished(parseLedger(ledger)) };
  }
}
