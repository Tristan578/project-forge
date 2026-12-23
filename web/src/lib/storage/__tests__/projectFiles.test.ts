// @vitest-environment node
// What is sent to the bucket for the files of projects. The database tests replace these
// functions, so nothing else sees a swapped argument.
import { S3Client } from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyInR2, emptyInR2, readFileFromR2 } from '../r2';

let send: ReturnType<typeof spyOnSend>;
const spyOnSend = () => vi.spyOn(S3Client.prototype, 'send');
const answer = (value: unknown) => send.mockImplementationOnce(async () => value as never);
/** Which command was sent, and with what. */
const sent = () => {
  const command = send.mock.calls[0][0] as unknown as { constructor: { name: string }; input: unknown };
  return [command.constructor.name, command.input];
};

beforeEach(() => {
  // Each test needs a new one: a restored spy would send for real.
  send = spyOnSend().mockImplementation(async () => { throw new Error('nothing to answer'); });
  vi.stubEnv('ASSET_R2_ACCOUNT_ID', 'account');
  vi.stubEnv('ASSET_R2_ACCESS_KEY_ID', 'id');
  vi.stubEnv('ASSET_R2_SECRET_ACCESS_KEY', 'secret');
  vi.stubEnv('ASSET_BUCKET_NAME', 'files');
});
afterEach(() => vi.unstubAllEnvs());

describe('readFileFromR2', () => {
  const object = (ContentLength: number | undefined) => ({
    ETag: '"tag"', ContentLength, Body: { transformToByteArray: vi.fn(async () => new Uint8Array([1, 2])) },
  });

  it('gives the bytes, and the tag that they belong to', async () => {
    answer(object(2));
    expect(await readFileFromR2('uploads/1', 2)).toEqual({ bytes: new Uint8Array([1, 2]), etag: '"tag"' });
    expect(sent()).toEqual(['GetObjectCommand', { Bucket: 'files', Key: 'uploads/1' }]);
  });

  it.each([3, undefined])('does not read an object of %s bytes when 2 are allowed', async (length) => {
    const large = object(length);
    answer(large);
    await expect(readFileFromR2('uploads/1', 2)).rejects.toThrow('larger than allowed');
    expect(large.Body.transformToByteArray).not.toHaveBeenCalled();
  });

  it('tells a missing object from a failure', async () => {
    send.mockImplementationOnce(async () => { throw Object.assign(new Error('gone'), { name: 'NoSuchKey' }); });
    expect(await readFileFromR2('uploads/1', 2)).toBeNull();
    send.mockImplementationOnce(async () => { throw new Error('down'); });
    await expect(readFileFromR2('uploads/1', 2)).rejects.toThrow('down');
  });
});

it('copies what was checked, and nothing newer', async () => {
  answer({});
  await copyInR2('uploads/1', 'blobs/a/b', '"tag"', 'image/png');
  expect(sent()).toEqual(['CopyObjectCommand', {
    Bucket: 'files', CopySource: 'files/uploads/1', Key: 'blobs/a/b', CopySourceIfMatch: '"tag"',
    ContentType: 'image/png', MetadataDirective: 'REPLACE',
  }]);
});

it('leaves an empty object, whatever was there', async () => {
  answer({});
  await emptyInR2('uploads/1');
  expect(sent()).toEqual(['PutObjectCommand', {
    Bucket: 'files', Key: 'uploads/1', Body: '', ContentType: 'application/octet-stream',
  }]);
});
