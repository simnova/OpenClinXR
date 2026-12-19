import { createMongoMemoryTestContext, mongoMemoryServerTestOptions } from "@cellix/server-mongodb-memory-mock";
import type { MongoMemoryServer } from "mongodb-memory-server";
import { Mongoose } from "mongoose";

export { mongoMemoryServerTestOptions };

export type MongooseMemoryTestContext = {
  server: MongoMemoryServer;
  mongoose: Mongoose;
  close: () => Promise<void>;
};

export async function createMongooseMemoryTestContext(): Promise<MongooseMemoryTestContext> {
  // Delegates to the shared cellix harness, which retries startup when the
  // port mongodb-memory-server probed is taken before mongod binds it.
  const context = await createMongoMemoryTestContext();
  const mongoose = new Mongoose();
  try {
    await mongoose.connect(context.server.getUri());
  } catch (error) {
    await context.close();
    throw error;
  }

  return {
    server: context.server,
    mongoose,
    close: async () => {
      try {
        await mongoose.disconnect();
      } finally {
        await context.close();
      }
    },
  };
}
