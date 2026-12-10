import type { ArtistCatalogListing } from '../../core/types.ts';
import { extractEdition } from './extractEdition.ts';
import { linkEditionsIntoSeries } from './linker.ts';
import type { CompileCatalogOptions, CompiledCatalog } from './types.ts';

/**
 * Unified Work-Graph Catalog Compiler entry point:
 * Raw multi-source listings -> Edition feature extraction -> E-Hentai version filtering ->
 * Scored constrained union-find linking -> Series/Work/Bundle/Placeholder synthesis.
 */
export function compileCatalog(
  listings: ArtistCatalogListing[],
  options?: CompileCatalogOptions
): CompiledCatalog {
  const editions = listings.map((listing) => extractEdition(listing));
  const linked = linkEditionsIntoSeries(editions, {
    queryCreator: options?.queryCreator,
    overrides: options?.overrides,
  });

  return {
    editionsInputCount: editions.length,
    editionsAfterVersionFilter: linked.editionsAfterVersionFilter,
    supersededDroppedCount: linked.supersededDroppedCount,
    works: linked.works,
    bundles: linked.bundles,
    series: linked.series,
    borderlineLinks: linked.borderlineLinks,
  };
}
