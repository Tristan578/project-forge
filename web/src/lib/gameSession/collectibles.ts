import type { GameComponentData } from '@/stores/slices/types';

/** How much the score grows when the object with these components is collected. */
export function valueOfCollectible(components: readonly GameComponentData[] = []): number {
  return components.reduce((sum, component) => sum + (component.type === 'collectible' ? component.collectible.value : 0), 0);
}
