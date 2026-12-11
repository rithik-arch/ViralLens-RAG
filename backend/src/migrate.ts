import { DataTypes } from "sequelize";
import { SequelizeStorage, Umzug } from "umzug";
import { sequelize } from "./db";

const common = {
  id: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
  active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
  created_at: { type: DataTypes.DATE(3), allowNull: false },
  updated_at: { type: DataTypes.DATE(3), allowNull: false },
};
const userId = {
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: "users", key: "id" },
  onDelete: "RESTRICT",
};
const options = { charset: "utf8mb4", collate: "utf8mb4_0900_ai_ci" };
const fileId = { ...userId, references: { model: "files", key: "id" } };

export const migrator = new Umzug({
  context: sequelize.getQueryInterface(),
  storage: new SequelizeStorage({ sequelize }),
  logger: console,
  migrations: [
    {
      name: "20261211-01-create-users",
      up: async ({ context }) => {
        await context.createTable("users", {
          ...common,
          email: { type: DataTypes.STRING(254), allowNull: false, unique: true },
          username: { type: DataTypes.STRING(32), allowNull: false, unique: true },
          password_hash: { type: DataTypes.STRING, allowNull: false },
        }, options);
      },
    },
    {
      name: "20261211-02-create-accesstokens",
      up: async ({ context }) => {
        await context.createTable("accesstokens", {
          ...common,
          user_id: userId,
          expires_at: { type: DataTypes.DATE, allowNull: false },
        }, options);
      },
    },
    {
      name: "20261211-03-create-files",
      up: async ({ context }) => {
        await context.createTable("files", {
          ...common,
          user_id: userId,
          original_name: { type: DataTypes.STRING, allowNull: false },
          size: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
          purged_at: { type: DataTypes.DATE, allowNull: true },
        }, options);
      },
    },
    {
      name: "20261211-04-add-file-index-state",
      up: async ({ context }) => {
        const fields = await context.describeTable("files");
        if (!fields.index_status) {
          await context.addColumn("files", "index_status", {
            type: DataTypes.STRING(16), allowNull: false, defaultValue: "not_indexed",
          });
        }
        if (!fields.index_error) await context.addColumn("files", "index_error", DataTypes.STRING(24));
      },
    },
    {
      name: "20261211-05-create-document-chunks",
      up: async ({ context }) => {
        await context.createTable("document_chunks", {
          ...common,
          file_id: fileId,
          page: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
          position: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
          text: DataTypes.TEXT,
          embedding: DataTypes.BLOB,
        }, {
          ...options,
          uniqueKeys: { document_chunk_position: { fields: ["file_id", "position"] } },
        });
      },
    },
    {
      name: "20261211-06-create-document-chat-turns",
      up: async ({ context }) => {
        await context.createTable("document_chat_turns", {
          ...common,
          file_id: fileId,
          request_id: { type: DataTypes.UUID, allowNull: false },
          question: DataTypes.TEXT,
          answer: DataTypes.TEXT,
          citations: DataTypes.JSON,
        }, {
          ...options,
          uniqueKeys: { document_chat_request: { fields: ["file_id", "request_id"] } },
        });
      },
    },
    {
      name: "20261211-07-track-embedding-model",
      up: async ({ context }) => {
        const columns = await context.describeTable("files");
        if (!columns.embedding_model) {
          await context.addColumn("files", "embedding_model", {
            type: DataTypes.STRING(64), allowNull: false, defaultValue: "text-embedding-3-small",
          });
        }
      },
    },
  ],
});

if (require.main === module) {
  migrator.up()
    .catch((error: unknown) => {
      console.error("Could not migrate the database.", error);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}
