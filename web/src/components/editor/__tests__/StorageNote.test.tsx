/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@/test/utils/componentTestUtils';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { StorageNote } from '../StorageNote';

const MB = 1024 * 1024;
const use = (usedMb: number) => useProjectAssets.setState({ usage: { usedBytes: usedMb * MB, limitBytes: 500 * MB } });
afterEach(() => { cleanup(); useProjectAssets.setState({ usage: null }); });

describe('StorageNote', () => {
  it('says that generated files count, before one is paid for', () => {
    use(120);
    render(<StorageNote />);
    expect(screen.getByText('Generated files count towards your file storage: 120 MB of 500 MB in use.')).toBeDefined();
  });

  it('warns when the result may not be stored, and says how to make room', () => {
    use(495);
    render(<StorageNote onlyWhenLow />);
    expect(screen.getByRole('alert').textContent).toMatch(/495 MB of 500 MB.*as long as this tab.*delete projects.*upgrade/);
  });

  it('is silent where nothing is known, and in the chat while there is room', () => {
    const { container, rerender } = render(<StorageNote />);
    expect(container.textContent).toBe('');
    use(120);
    rerender(<StorageNote onlyWhenLow />);
    expect(container.textContent).toBe('');
  });

  it.each(['Model', 'Music', 'PixelArt', 'Skybox', 'Sound', 'Sprite', 'Texture'])('is in the dialog that generates: %s', (kind) => {
    expect(readFileSync(join(__dirname, `../Generate${kind}Dialog.tsx`), 'utf8')).toMatch(/^ +<StorageNote \/>$/m);
  });
});
