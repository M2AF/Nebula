// Run from an assembled p2r3/convert checkout with this file copied into its root.
import {build,mergeConfig} from 'vite';import config from './vite.config.js';
await build(mergeConfig(config,{build:{rollupOptions:{input:'nebula.html'},outDir:'nebula-dist',chunkSizeWarningLimit:2000}}));
