import { defineConfig, type Plugin } from 'vite';

function singleFileInlinePlugin(): Plugin {
  return {
    name: 'qingview-single-file-inline',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = bundle['index.html'];
      if (!htmlAsset || htmlAsset.type !== 'asset') return;

      let html = String(htmlAsset.source);
      const toDelete: string[] = [];

      // Inline all emitted CSS assets
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const css = String(item.source);
          const escapedName = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const linkRe = new RegExp(
            `<link\\s+[^>]*href=["']/?${escapedName}["'][^>]*>`,
            'i',
          );
          if (linkRe.test(html)) {
            html = html.replace(linkRe, () => `<style>${css}</style>`);
            toDelete.push(fileName);
          }
        }
      }

      // Inline entry JS chunk
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'chunk' && item.isEntry) {
          const safeJs = item.code.replace(/<\/script>/gi, '<\\/script>');
          const escapedName = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const scriptRe = new RegExp(
            `<script\\s+[^>]*src=["']/?${escapedName}["'][^>]*>\\s*</script>`,
            'i',
          );
          if (scriptRe.test(html)) {
            html = html.replace(scriptRe, () => `<script type="module">${safeJs}</script>`);
            toDelete.push(fileName);
          }
        }
      }

      for (const key of toDelete) {
        delete bundle[key];
      }

      // Compact HTML comments outside inline style/script blocks
      htmlAsset.source = html.replace(/<!--[\s\S]*?-->/g, '');
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [singleFileInlinePlugin()],
  build: {
    outDir: 'dist',
    assetsInlineLimit: 100000,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
