import { expect, it } from 'vitest';
import { dropSentPicture, keepSentPicture, nameSentPicture, uploadedPicture } from '../uploadedPictures';

const picture = (content: string) => `data:image/png;base64,${content}`;

it('gives each picture to the asset that the engine made of it, also when two have one name', () => {
  keepSentPicture('pixel-art.png', picture('one'));
  keepSentPicture('pixel-art.png', picture('two'));
  keepSentPicture('pixel-art.png', picture('refused'));
  dropSentPicture('pixel-art.png');
  nameSentPicture('pixel-art.png', 'a');
  nameSentPicture('pixel-art.png', 'b');
  nameSentPicture('pixel-art.png', 'c');
  expect(['a', 'b', 'c'].map(uploadedPicture)).toEqual([picture('one'), picture('two'), undefined]);
});

it('forgets the oldest when they take too much room', () => {
  for (const id of ['old', 'middle', 'new']) {
    keepSentPicture(id, picture('x'.repeat(8_000_000)));
    nameSentPicture(id, id);
  }
  expect(uploadedPicture('old')).toBeUndefined();
  expect(uploadedPicture('new')).toBeDefined();
});
