// Margin Photoshoot — P3 Elements & Graphics Library public entry point.
// Implements Shared Module Contract v1:
// - mountElements(root, {insert}) -> cleanup function
// - validateVector(spec) -> boolean
// - drawVector(ctx, spec, resolvePaint) -> boolean

export {mountElements} from './ui.js';
export {validateVector, drawVector, drawElementPreview, extractVectorColors} from './vector.js';
export {parseSvgToVector} from './svg-parser.js';
export {getCatalogManifest, loadCategory, loadAllCategories, searchElements, getElementById, getElementsByIds, clearCatalogCache} from './catalog.js';
export {createElementsStore} from './store.js';
