import { BadRequestException, Body, Query, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

export class ZodPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value ?? {});
    if (!r.success) throw new BadRequestException({ message: 'Validation failed', errors: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return r.data;
  }
}
export const ZBody = (schema: ZodType) => Body(new ZodPipe(schema));
export const ZQuery = (schema: ZodType) => Query(new ZodPipe(schema));
