import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __byai_prisma: PrismaClient | undefined;
}

function instance(): PrismaClient {
  const client = global.__byai_prisma ?? new PrismaClient();
  if (process.env.NODE_ENV !== 'production') {
    global.__byai_prisma = client;
  }
  return client;
}

// The client is built on FIRST USE, never on import. BY AI treats the database
// as optional, but this module was previously imported for its `PrismaClient`
// type alone, which still ran `new PrismaClient()` and surfaced a
// PrismaClientInitializationError as an unhandled rejection during boot.
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = instance() as unknown as Record<string | symbol, unknown>;
    const value = client[property];
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

export * from '@prisma/client';
