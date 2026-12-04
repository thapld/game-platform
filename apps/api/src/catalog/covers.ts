import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { storageConfig } from '@gp/hosting';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export const coverWidths = [320, 640, 1280] as const;
export const maxCoverBytes = 8 * 1024 * 1024;
type Width = (typeof coverWidths)[number];
const coverKey = (gameId: string, coverId: string, width: Width) => `covers/${gameId}/${coverId}/${width}.webp`;
const coverPath = z.object({
  gameId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),
  coverId: z.uuid(),
  file: z.enum(['320.webp', '640.webp', '1280.webp']),
});

export function coverStorage() {
  const { bucket: Bucket, client: config } = storageConfig(process.env);
  const storage = new S3Client(config);
  return {
    close: () => storage.destroy(),
    async put(gameId: string, coverId: string, width: Width, Body: Buffer) {
      await storage.send(new PutObjectCommand({
        Bucket, Key: coverKey(gameId, coverId, width), Body, ContentType: 'image/webp',
      }));
    },
    get: (gameId: string, coverId: string, width: Width) => storage.send(new GetObjectCommand({
      Bucket, Key: coverKey(gameId, coverId, width),
    })),
    async remove(gameId: string, coverId: string) {
      await storage.send(new DeleteObjectsCommand({
        Bucket, Delete: { Objects: coverWidths.map((width) => ({ Key: coverKey(gameId, coverId, width) })) },
      }));
    },
  };
}

export function registerCoverReads(app: FastifyInstance) {
  const storage = coverStorage();
  app.addHook('onClose', storage.close);
  app.get('/api/covers/:gameId/:coverId/:file', async (request, reply) => {
    const result = coverPath.safeParse(request.params);
    if (!result.success) return reply.code(404).send({ error: 'Cover not found' });
    const { gameId, coverId, file } = result.data;
    try {
      const asset = await storage.get(gameId, coverId, Number.parseInt(file, 10) as Width);
      if (!asset.Body) return reply.code(404).send({ error: 'Cover not found' });
      return reply.type('image/webp').header('x-content-type-options', 'nosniff')
        .header('cache-control', 'public, max-age=31536000, immutable').send(asset.Body);
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
        return reply.code(404).send({ error: 'Cover not found' });
      }
      throw error;
    }
  });
}
