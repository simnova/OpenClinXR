import { type Db, MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createMongoMemoryServerWithPortRetry } from "@server-mongodb-memory-mock-lib/port-retry";

// The MongoDB version is in the root package.json (`config.mongodbMemoryServer`), where the
// install step reads it too. Naming it here again would make tests download a second one.
export const mongoMemoryServerTestOptions = {
  instance: {
    launchTimeout: 60_000,
  },
};

type MongoMemoryTestContext = {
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
