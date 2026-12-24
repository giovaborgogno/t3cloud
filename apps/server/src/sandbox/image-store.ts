import type { Database } from "@t3cloud/db";
import * as schema from "@t3cloud/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type { ImageStore, StoredImage } from "./sdk/adapter.ts";

export type ImageStores = (account: string) => ImageStore;

export const databaseImages = (db: Database): ImageStores => (account) => {
  const { sandboxImage } = schema;
  const ofAccount = eq(sandboxImage.account, account);
  return {
    list: () =>
      db.select({ name: sandboxImage.name, snapshotId: sandboxImage.snapshotId }).from(sandboxImage).where(ofAccount).orderBy(desc(sandboxImage.createdAt)),
    async save({ name, snapshotId }) {
      await db.insert(sandboxImage).values({ account, name, snapshotId }).onConflictDoUpdate({
        target: [sandboxImage.account, sandboxImage.name], set: { snapshotId, createdAt: new Date() },
      });
    },
    async forget(name) {
      await db.delete(sandboxImage).where(and(ofAccount, eq(sandboxImage.name, name)));
    },
  };
};

export function memoryImages(): ImageStores {
  const accounts = new Map<string, Map<string, StoredImage>>();
  return (account) => {
    const images = accounts.get(account) ?? new Map<string, StoredImage>();
    accounts.set(account, images);
    return {
      list: async () => [...images.values()],
      save: async (image) => void images.set(image.name, image),
      forget: async (name) => void images.delete(name),
    };
  };
}
