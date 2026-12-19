import { type Db, MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createMongoMemoryServerWithPortRetry } from "./port-retry.js";

export const mongoMemoryServerTestOptions = {
  binary: {
    version: "7.0.24",
  },
  instance: {
    launchTimeout: 60_000,
  },
};

export type MongoMemoryTestContext = {
  server: MongoMemoryServer;
  client: MongoClient;
  db: Db;
  close(): Promise<void>;
};

export async function createMongoMemoryTestContext(databaseName = "test_db"): Promise<MongoMemoryTestContext> {
  const server = await createMongoMemoryServerWithPortRetry(() =>
    MongoMemoryServer.create(mongoMemoryServerTestOptions)
  );
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
  } catch (error) {
    await server.stop();
    throw error;
  }
  const db = client.db(databaseName);

  return {
    server,
    client,
    db,
    async close() {
      await client.close();
      await server.stop();
    },
  };
}
