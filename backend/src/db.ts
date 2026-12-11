import { DataTypes, Model, Sequelize } from "sequelize";
import type { CreationOptional, InferAttributes, InferCreationAttributes } from "sequelize";
import { secret } from "./config";

export const sequelize = new Sequelize(
  process.env.DB_NAME ?? "virallens",
  process.env.DB_USER ?? "root",
  secret("DB_PASSWORD"),
  {
    host: process.env.DB_HOST ?? "127.0.0.1",
    dialect: "mysql",
    port: Number(process.env.DB_PORT ?? 3306),
    logging: false,
    define: { underscored: true },
  },
);

const id = { type: DataTypes.UUID, primaryKey: true };
const active = { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 };
const userId = { type: DataTypes.UUID, allowNull: false };

export class User extends Model<InferAttributes<User>, InferCreationAttributes<User>> {
  declare id: string;
  declare email: string;
  declare username: string;
  declare passwordHash: string;
  declare active: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

User.init({
  id,
  email: { type: DataTypes.STRING(254), allowNull: false, unique: true },
  username: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  passwordHash: { type: DataTypes.STRING, allowNull: false },
  active,
  createdAt: DataTypes.DATE(3),
  updatedAt: DataTypes.DATE(3),
}, { sequelize, tableName: "users" });

export class AccessToken extends Model<InferAttributes<AccessToken>, InferCreationAttributes<AccessToken>> {
  declare id: string;
  declare userId: string;
  declare expiresAt: Date;
  declare active: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

AccessToken.init({
  id,
  userId,
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  active,
  createdAt: DataTypes.DATE(3),
  updatedAt: DataTypes.DATE(3),
}, { sequelize, tableName: "accesstokens" });

export class UserFile extends Model<InferAttributes<UserFile>, InferCreationAttributes<UserFile>> {
  declare id: string;
  declare userId: string;
  declare originalName: string;
  declare size: number;
  declare active: CreationOptional<number>;
  declare purgedAt: Date | null;
  declare embeddingModel: CreationOptional<string>;
  declare indexStatus: CreationOptional<IndexStatus>;
  declare indexError: IndexError | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

export type IndexStatus = "not_indexed" | "queued" | "indexing" | "ready" | "failed";
export type IndexError = "no_searchable_text" | "encrypted_pdf" | "unreadable_pdf" | "index_limit" | "temporary" | "provider_changed";
export type Citation = { chunkId: string; page: number; quote: string };

UserFile.init({
  id,
  userId,
  originalName: { type: DataTypes.STRING, allowNull: false },
  size: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  active,
  purgedAt: DataTypes.DATE,
  embeddingModel: { type: DataTypes.STRING(64), allowNull: false, defaultValue: "text-embedding-3-small" },
  indexStatus: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "not_indexed" },
  indexError: DataTypes.STRING(24),
  createdAt: DataTypes.DATE(3),
  updatedAt: DataTypes.DATE(3),
}, { sequelize, tableName: "files" });

const fileId = { type: DataTypes.UUID, allowNull: false };

export class DocumentChunk extends Model<InferAttributes<DocumentChunk>, InferCreationAttributes<DocumentChunk>> {
  declare id: string;
  declare fileId: string;
  declare page: number;
  declare position: number;
  declare text: string | null;
  declare embedding: Buffer | null;
  declare active: CreationOptional<number>;
}

DocumentChunk.init({
  id,
  fileId,
  page: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  position: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  text: DataTypes.TEXT,
  embedding: DataTypes.BLOB,
  active,
}, { sequelize, tableName: "document_chunks" });

export class ChatTurn extends Model<InferAttributes<ChatTurn>, InferCreationAttributes<ChatTurn>> {
  declare id: string;
  declare fileId: string;
  declare requestId: string;
  declare question: string | null;
  declare answer: string | null;
  declare citations: Citation[] | null;
  declare active: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
}

ChatTurn.init({
  id,
  fileId,
  requestId: { type: DataTypes.UUID, allowNull: false },
  question: DataTypes.TEXT,
  answer: DataTypes.TEXT,
  citations: DataTypes.JSON,
  active,
  createdAt: DataTypes.DATE(3),
}, { sequelize, tableName: "document_chat_turns" });
