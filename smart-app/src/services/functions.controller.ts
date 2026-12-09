import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { CustomerSessionInfo } from '@hsuite/smart-engines-sdk';
import { Public } from '../auth/public.decorator';
import { extractBearer } from '../common/extract-bearer';
import { ZodValidationPipe } from '../validators/zod-validation.pipe';
import { FunctionsService } from './functions.service';
import {
  FunctionInfo,
  FunctionInvocation,
  FunctionLogEntry,
} from './functions-store.service';
import {
  DeployFunctionDto,
  DeployFunctionSchema,
  EvalFunctionDto,
  EvalFunctionSchema,
} from './functions.schemas';

/**
 * Serverless Functions HTTP surface for this app.
 *
 *   POST   /functions                  , deploy a new function (signed server-side) — OWNED by the caller
 *   GET    /functions                  , list functions visible to the caller (app-shared + own)
 *   GET    /functions/:id              , fetch one the caller may see
 *   POST   /functions/:id/invoke       , invoke with an input payload
 *   POST   /functions/:id/pause        , pause an OWNED function (owner only)
 *   POST   /functions/:id/resume       , resume an OWNED function (owner only)
 *   GET    /functions/:id/logs         , the caller's own execution logs
 *   GET    /functions/:id/code         , source + hash of a function the caller may see
 *   DELETE /functions/:id              , remove an OWNED function (owner only)
 *   GET    /functions/status           , show whether the backend is using the
 *                                          live cluster or the in-memory fallback
 *
 * Cluster mode: every route acts FOR the calling customer.
 * The bearer the global `CustomerSessionGuard` validated is forwarded on every
 * host call (`BaasService.forCustomer`), and the HOST enforces ownership: a
 * deploy is bound to the customer (a same-name deploy by someone else is a
 * different function), a list / get / code / logs sees only the customer's own
 * functions plus the app's shared ones (and on a shared function only the
 * customer's own runs), a delete reaches only their own. The app-side checks in
 * `FunctionsService` only ever refuse on top of that.
 *
 * Open mode (no cluster credentials): an in-memory simulation serves every
 * route, so this app remains fork-and-run with zero credentials.
 */
@ApiTags('functions')
@Controller('functions')
export class FunctionsController {
  constructor(private readonly functions: FunctionsService) {}

  // Public mode probe — the dapp calls this before login to show a
  // cluster/in-memory badge, so it must skip the CustomerSessionGuard.
  @Public()
  @Get('status')
  status(): { mode: 'cluster' | 'memory' } {
    return { mode: this.functions.isClusterMode() ? 'cluster' : 'memory' };
  }

  @Post()
  async deploy(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Body(new ZodValidationPipe(DeployFunctionSchema))
    body: DeployFunctionDto,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInfo> {
    try {
      // The CustomerSessionGuard validated the bearer onto request.customer, so
      // the connected wallet (never the client body) is the owner, and the
      // bearer goes to the host so it binds the function to that customer.
      return await this.functions.deploy(
        {
          name: body.name,
          code: body.code,
          runtime: body.runtime,
          triggers: body.triggers,
          resources: body.resources,
          paramSchema: body.paramSchema,
        },
        request.customer?.customerAddress,
        extractBearer(authorization),
      );
    } catch (error) {
      // A deterministic cluster rejection (e.g. "maximum 10 functions allowed",
      // quota) carries the host's status — surface its real message verbatim so
      // the dapp shows WHY the deploy was refused instead of a generic 500.
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
        throw new HttpException((error as Error).message || 'Deploy rejected', statusCode);
      }
      throw error;
    }
  }

  // GET /functions is guarded (not @Public): in cluster mode the host lists the
  // caller's own functions plus the shared set, nothing else.
  @Get()
  async list(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Headers('authorization') authorization?: string,
  ): Promise<{ functions: FunctionInfo[] }> {
    return {
      functions: await this.functions.listForOwner(request.customer?.customerAddress, extractBearer(authorization)),
    };
  }

  // Declared BEFORE the `:functionId` routes so the literal `eval` segment is
  // never shadowed by the param matcher.
  @Post('eval')
  async eval(
    @Body(new ZodValidationPipe(EvalFunctionSchema))
    body: EvalFunctionDto,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInvocation> {
    try {
      return await this.functions.eval(
        {
          code: body.code,
          name: body.name,
          runtime: body.runtime,
          resources: body.resources,
          input: body.input,
        },
        extractBearer(authorization),
      );
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 429) {
        throw new HttpException('Daily function invocation quota exceeded', 429);
      }
      throw error;
    }
  }

  // get / logs / code are owner-scoped by the HOST: they are read as the caller,
  // so another customer's function is a 404, exactly like an unknown id.
  @Get(':functionId')
  async get(
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInfo> {
    const fn = await this.functions.get(functionId, extractBearer(authorization));
    if (!fn) throw new NotFoundException(`function ${functionId} not found`);
    return fn;
  }

  @Post(':functionId/invoke')
  async invoke(
    @Param('functionId') functionId: string,
    @Body() body: { input?: unknown } | Record<string, unknown>,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInvocation> {
    // Accept either `{ input: ... }` (this app's convention) or a raw payload.
    const input = body && typeof body === 'object' && 'input' in body ? (body as { input?: unknown }).input : body;
    try {
      const result = await this.functions.invoke(functionId, input, extractBearer(authorization));
      if (!result) throw new NotFoundException(`function ${functionId} not found`);
      return result;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 429) {
        throw new HttpException('Daily function invocation quota exceeded', 429);
      }
      throw error;
    }
  }

  @Get(':functionId/logs')
  async logs(
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<{ logs: FunctionLogEntry[] }> {
    const customerToken = extractBearer(authorization);
    const fn = await this.functions.get(functionId, customerToken);
    if (!fn) throw new NotFoundException(`function ${functionId} not found`);
    return { logs: await this.functions.logs(functionId, undefined, customerToken) };
  }

  /**
   * Reveal a function's source for the dapp's "view body" panel: the host's
   * stored source + hash for a function the caller may see. A function with
   * neither (unknown, or not the caller's to see) → 404.
   */
  @Get(':functionId/code')
  async code(
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<{ functionId: string; code: string | null; codeHash?: string }> {
    const result = await this.functions.code(functionId, extractBearer(authorization));
    if (result.code === null && !result.codeHash) {
      throw new NotFoundException(`function ${functionId} not found`);
    }
    return result;
  }

  @Delete(':functionId')
  async remove(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<{ deleted: true }> {
    // Cluster mode: the delete goes to the host AS the caller, which deletes only
    // their own function (a shared or another customer's one is a 404); a
    // recorded owner that is not the caller is refused here first (403). Open
    // mode is an ungated delete from the in-memory store.
    const deleted = await this.functions.removeForOwner(
      functionId,
      request.customer?.customerAddress,
      extractBearer(authorization),
    );
    if (!deleted) throw new NotFoundException(`function ${functionId} not found`);
    return { deleted: true };
  }

  @Post(':functionId/pause')
  async pause(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInfo> {
    // The host's owner gate, as the caller: an app-owned fn or another user's fn
    // is the host's 404, the same as an unknown id — no existence oracle.
    return this.functions.pause(functionId, request.customer?.customerAddress, extractBearer(authorization));
  }

  @Post(':functionId/resume')
  async resume(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Param('functionId') functionId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<FunctionInfo> {
    return this.functions.resume(functionId, request.customer?.customerAddress, extractBearer(authorization));
  }
}
