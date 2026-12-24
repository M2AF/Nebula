// Accessible, lazy-rendered Elements panel UI for Margin Photoshoot (270px dark purple theme).
// Mounted via mountElements(root, {insert}) per Shared Module Contract v1.

import {drawElementPreview} from './vector.js';
import {parseSvgToVector} from './svg-parser.js';
import {
  getCatalogManifest,
  loadCategory,
  getElementsByIds,
  searchElements,
} from './catalog.js';
import {createElementsStore} from './store.js';

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function renderCanvasThumb(canvas, spec, width, height, padding = 5) {
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  drawElementPreview(ctx, spec, width, height, {padding});
  ctx.restore();
}

export function mountElements(root, {insert, store: externalStore} = {}) {
  if (!root) throw new Error('mountElements requires a root DOM element');
  if (typeof insert !== 'function') throw new Error('mountElements requires an insert(spec) callback');

  const store = externalStore || createElementsStore();
  let destroyed = false;
  let activeTab = 'browse'; // 'browse' | 'recent' | 'saved' | 'uploads'
  let activeCategoryId = null;
  let activeCollectionId = null;
  let searchQuery = '';
  let searchTimer = null;
  let statusBanner = null; // {kind: 'error'|'success', text: string}
  let manifest = null;
  let activePopover = null;
  let renderSeq = 0;

  // Lazy thumbnail IntersectionObserver
  const pendingThumbs = new WeakMap();
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const job = pendingThumbs.get(entry.target);
          if (job) {
            pendingThumbs.delete(entry.target);
            observer.unobserve(entry.target);
            job();
          }
        }
      }, {rootMargin: '80px'})
    : null;

  function lazyCanvas(spec, width, height, padding = 5, eager = false) {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const draw = () => renderCanvasThumb(canvas, spec, width, height, padding);
    if (!eager && observer) {
      pendingThumbs.set(canvas, draw);
      observer.observe(canvas);
    } else {
      draw();
    }
    return canvas;
  }

  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  }

  function setStatus(kind, text) {
    statusBanner = text ? {kind, text} : null;
    renderStatus();
  }

  function handleInsert(item) {
    if (!item || !item.spec) return;
    closePopover();
    store.recordRecent(item.id);
    insert(structuredClone(item.spec));
  }

  async function handleSvgFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    let added = 0;
    let lastError = null;
    for (const file of files) {
      try {
        const text = await file.text();
        const res = parseSvgToVector(text, {name: file.name});
        if (!res.ok) {
          lastError = `${file.name}: ${res.error}`;
          continue;
        }
        const saved = store.addUpload(res.spec, res.spec.name);
        if (saved) added++;
      } catch (err) {
        lastError = `${file.name}: ${err?.message || 'Could not read SVG file.'}`;
      }
    }
    if (added > 0 && !lastError) {
      setStatus('success', `Uploaded ${added} SVG ${added === 1 ? 'graphic' : 'graphics'}.`);
      activeTab = 'uploads';
      activeCategoryId = null;
      activeCollectionId = null;
      searchQuery = '';
      searchInput.value = '';
      updateClearBtn();
    } else if (added > 0 && lastError) {
      setStatus('error', `Uploaded ${added}, rejected 1: ${lastError}`);
    } else if (lastError) {
      setStatus('error', lastError);
    }
    render();
  }

  function openCollectionPopover(anchorBtn, item) {
    closePopover();
    const rect = anchorBtn.getBoundingClientRect();
    const pop = el('div', {class: 'ps-el-popover', role: 'dialog', 'aria-label': `Add ${item.name} to collection`});

    const rebuildPop = () => {
      pop.replaceChildren();
      const head = el('div', {class: 'ps-el-popover-head'},
        el('span', {}, 'Save to collection'),
        el('button', {type: 'button', class: 'ps-el-status-close', 'aria-label': 'Close', onclick: closePopover}, '×')
      );
      pop.append(head);

      const cols = store.getCollections();
      if (cols.length === 0) {
        pop.append(el('div', {style: 'font-size:11px;color:var(--muted,#9aa3ad)'}, 'Create a collection below:'));
      } else {
        for (const col of cols) {
          const checked = col.itemIds.includes(item.id);
          const cb = el('input', {
            type: 'checkbox',
            onchange: () => {
              if (cb.checked) store.addToCollection(col.id, item.id);
              else store.removeFromCollection(col.id, item.id);
            },
          });
          cb.checked = checked;
          pop.append(el('label', {class: 'ps-el-popover-item'}, cb, el('span', {}, `${col.name} (${col.itemIds.length})`)));
        }
      }

      const newInput = el('input', {type: 'text', placeholder: 'New collection…', 'aria-label': 'New collection name', maxlength: 60});
      const createRow = el('div', {class: 'ps-el-col-create'},
        newInput,
        el('button', {
          type: 'button',
          onclick: () => {
            const created = store.createCollection(newInput.value);
            if (created) {
              store.addToCollection(created.id, item.id);
              rebuildPop();
            }
          },
        }, 'Add')
      );
      newInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const created = store.createCollection(newInput.value);
          if (created) {
            store.addToCollection(created.id, item.id);
            rebuildPop();
          }
        }
      });
      pop.append(createRow);
    };

    rebuildPop();
    document.body.append(pop);
    const left = Math.max(8, Math.min(window.innerWidth - 220, rect.right - 210));
    const top = Math.max(8, Math.min(window.innerHeight - 190, rect.bottom + 4));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    activePopover = pop;
  }

  function makeAssetCard(item, {allowDeleteUpload = false, collectionId = null, eager = false} = {}) {
    const isFav = store.isFavourite(item.id);
    const card = el('div', {class: `ps-el-card${isFav ? ' is-fav' : ''}`, dataset: {elementId: item.id}});

    const insertBtn = el('button', {
      type: 'button',
      class: 'ps-el-insert-btn',
      title: `Insert ${item.name}`,
      'aria-label': `Insert ${item.name}`,
      onclick: () => handleInsert(item),
    },
      el('div', {class: 'ps-el-thumb-box'}, lazyCanvas(item.spec, 48, 44, 4, eager)),
      el('span', {class: 'ps-el-card-label'}, item.name)
    );

    const favBtn = el('button', {
      type: 'button',
      class: 'ps-el-mini-btn',
      title: isFav ? 'Remove from favourites' : 'Add to favourites',
      'aria-label': isFav ? `Unfavourite ${item.name}` : `Favourite ${item.name}`,
      'aria-pressed': String(isFav),
      onclick: e => {
        e.stopPropagation();
        store.toggleFavourite(item.id);
        render();
      },
    }, isFav ? '★' : '☆');

    const colBtn = el('button', {
      type: 'button',
      class: 'ps-el-mini-btn',
      title: 'Save to collection',
      'aria-label': `Save ${item.name} to collection`,
      onclick: e => {
        e.stopPropagation();
        openCollectionPopover(e.currentTarget, item);
      },
    }, '+');

    const actions = el('div', {class: 'ps-el-card-actions'}, favBtn, colBtn);

    if (collectionId) {
      actions.append(el('button', {
        type: 'button',
        class: 'ps-el-mini-btn',
        title: 'Remove from collection',
        'aria-label': `Remove ${item.name} from collection`,
        onclick: e => {
          e.stopPropagation();
          store.removeFromCollection(collectionId, item.id);
          render();
        },
      }, '×'));
    } else if (allowDeleteUpload) {
      actions.append(el('button', {
        type: 'button',
        class: 'ps-el-mini-btn',
        title: 'Delete uploaded SVG',
        'aria-label': `Delete ${item.name}`,
        onclick: e => {
          e.stopPropagation();
          store.removeUpload(item.id);
          render();
        },
      }, '×'));
    }

    card.append(insertBtn, actions);
    return card;
  }

  // Root shell
  const fileInput = el('input', {
    type: 'file',
    accept: '.svg,image/svg+xml',
    multiple: true,
    hidden: true,
    'aria-label': 'Upload SVG files',
    onchange: e => {
      handleSvgFiles(e.target.files);
      fileInput.value = '';
    },
  });

  const searchInput = el('input', {
    type: 'search',
    class: 'ps-el-search-input',
    placeholder: 'Search shapes, icons…',
    'aria-label': 'Search elements',
    oninput: () => {
      searchQuery = searchInput.value;
      updateClearBtn();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => render(), 90);
    },
  });

  const clearBtn = el('button', {
    type: 'button',
    class: 'ps-el-search-clear',
    title: 'Clear search',
    'aria-label': 'Clear search',
    hidden: true,
    onclick: () => {
      searchQuery = '';
      searchInput.value = '';
      updateClearBtn();
      render();
      searchInput.focus();
    },
  }, '×');

  function updateClearBtn() {
    clearBtn.hidden = !searchQuery;
  }

  const uploadBtn = el('button', {
    type: 'button',
    class: 'ps-el-upload-btn',
    title: 'Upload local SVG graphic',
    'aria-label': 'Upload SVG',
    onclick: () => fileInput.click(),
  }, '+ SVG');

  const tabsData = [
    {id: 'browse', label: 'Browse'},
    {id: 'recent', label: 'Recent'},
    {id: 'saved', label: 'Saved'},
    {id: 'uploads', label: 'Uploads'},
  ];

  const tabButtons = new Map();
  const tabBar = el('div', {class: 'ps-el-tabs', role: 'tablist', 'aria-label': 'Elements views'},
    ...tabsData.map(t => {
      const btn = el('button', {
        type: 'button',
        role: 'tab',
        class: 'ps-el-tab',
        dataset: {view: t.id},
        'aria-selected': String(t.id === activeTab),
        onclick: () => {
          activeTab = t.id;
          activeCategoryId = null;
          activeCollectionId = null;
          closePopover();
          syncTabs();
          render();
        },
      }, t.label);
      tabButtons.set(t.id, btn);
      return btn;
    })
  );

  function syncTabs() {
    for (const [id, btn] of tabButtons) {
      btn.setAttribute('aria-selected', String(id === activeTab));
    }
  }

  const statusHost = el('div');
  const contentHost = el('div', {class: 'ps-el-content'});

  const container = el('div', {class: 'ps-el'},
    el('div', {class: 'ps-el-top'},
      el('div', {class: 'ps-el-search-row'},
        el('div', {class: 'ps-el-search-wrap'},
          el('span', {class: 'ps-el-search-icon', 'aria-hidden': 'true'}, '⌕'),
          searchInput,
          clearBtn
        ),
        uploadBtn
      ),
      tabBar
    ),
    statusHost,
    contentHost,
    fileInput
  );

  function renderStatus() {
    statusHost.replaceChildren();
    if (!statusBanner) return;
    statusHost.append(
      el('div', {class: `ps-el-status is-${statusBanner.kind}`, role: 'status'},
        el('span', {}, statusBanner.text),
        el('button', {
          type: 'button',
          class: 'ps-el-status-close',
          'aria-label': 'Dismiss message',
          onclick: () => setStatus(null, null),
        }, '×')
      )
    );
  }

  async function render() {
    const seq = ++renderSeq;
    closePopover();
    syncTabs();

    if (!manifest) {
      try {
        manifest = await getCatalogManifest();
      } catch (err) {
        if (destroyed || seq !== renderSeq) return;
        contentHost.replaceChildren(el('div', {class: 'ps-el-empty'}, `Could not load Elements catalog: ${err.message}`));
        return;
      }
    }
    if (destroyed || seq !== renderSeq) return;

    const customUploads = store.getUploads();
    const trimmedQuery = searchQuery.trim();

    // Active search overrides tab view
    if (trimmedQuery) {
      const results = await searchElements(trimmedQuery, {
        categoryId: activeTab === 'browse' ? activeCategoryId : null,
        customItems: customUploads,
        limit: 120,
      });
      if (destroyed || seq !== renderSeq) return;

      contentHost.replaceChildren();
      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, `Results (${results.length})`),
          activeCategoryId
            ? el('button', {
                type: 'button',
                class: 'ps-el-link-btn',
                onclick: () => { activeCategoryId = null; render(); },
              }, 'Search all')
            : null
        )
      );

      if (results.length === 0) {
        contentHost.append(el('div', {class: 'ps-el-empty'}, `No elements match "${trimmedQuery}".`));
        return;
      }
      const grid = el('div', {class: 'ps-el-grid'});
      for (const item of results) grid.append(makeAssetCard(item));
      contentHost.append(grid);
      return;
    }

    // 1. BROWSE VIEW
    if (activeTab === 'browse') {
      if (activeCategoryId) {
        const catMeta = manifest.categories.find(c => c.id === activeCategoryId);
        const chunk = await loadCategory(activeCategoryId);
        if (destroyed || seq !== renderSeq) return;

        contentHost.replaceChildren();
        contentHost.append(
          el('div', {class: 'ps-el-crumb'},
            el('button', {
              type: 'button',
              class: 'ps-el-back-btn',
              onclick: () => { activeCategoryId = null; render(); },
            }, '← All'),
            el('span', {class: 'ps-el-crumb-title'}, catMeta?.name || chunk.name),
            el('span', {class: 'ps-el-count'}, String(chunk.items.length))
          )
        );
        const grid = el('div', {class: 'ps-el-grid'});
        for (const item of chunk.items) grid.append(makeAssetCard(item));
        contentHost.append(grid);
        return;
      }

      // Browse home: optional recent strip + category cards
      const recentIds = store.getRecents().slice(0, 6);
      const recentItems = recentIds.length ? await getElementsByIds(recentIds, customUploads) : [];
      if (destroyed || seq !== renderSeq) return;

      contentHost.replaceChildren();

      if (recentItems.length > 0) {
        contentHost.append(
          el('div', {class: 'ps-el-section-head'},
            el('h4', {class: 'ps-el-section-title'}, 'Recently used'),
            el('button', {
              type: 'button',
              class: 'ps-el-link-btn',
              onclick: () => { activeTab = 'recent'; render(); },
            }, 'See all')
          ),
          el('div', {class: 'ps-el-grid'}, ...recentItems.map(item => makeAssetCard(item)))
        );
      }

      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, 'Categories'),
          el('span', {class: 'ps-el-count'}, `${manifest.counts.total} items`)
        )
      );

      const catGrid = el('div', {class: 'ps-el-cat-grid'});
      for (const cat of manifest.categories) {
        const card = el('button', {
          type: 'button',
          class: 'ps-el-cat-card',
          dataset: {category: cat.id},
          title: `${cat.name} (${cat.count})`,
          onclick: () => { activeCategoryId = cat.id; render(); },
        },
          el('div', {class: 'ps-el-cat-thumb'}, lazyCanvas(cat.previewSpec, 92, 42, 4)),
          el('div', {class: 'ps-el-cat-meta'},
            el('span', {class: 'ps-el-cat-name'}, cat.name),
            el('span', {class: 'ps-el-count'}, String(cat.count))
          )
        );
        catGrid.append(card);
      }
      contentHost.append(catGrid);
      return;
    }

    // 2. RECENT VIEW
    if (activeTab === 'recent') {
      const recentIds = store.getRecents();
      const recentItems = await getElementsByIds(recentIds, customUploads);
      if (destroyed || seq !== renderSeq) return;

      contentHost.replaceChildren();
      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, 'Recently used'),
          el('span', {class: 'ps-el-count'}, String(recentItems.length))
        )
      );
      if (recentItems.length === 0) {
        contentHost.append(el('div', {class: 'ps-el-empty'}, 'Elements you insert will appear here for quick reuse.'));
        return;
      }
      contentHost.append(el('div', {class: 'ps-el-grid'}, ...recentItems.map(item => makeAssetCard(item))));
      return;
    }

    // 3. SAVED VIEW (Favourites + Personal Collections)
    if (activeTab === 'saved') {
      const collections = store.getCollections();

      if (activeCollectionId) {
        const col = collections.find(c => c.id === activeCollectionId);
        if (!col) {
          activeCollectionId = null;
          render();
          return;
        }
        const items = await getElementsByIds(col.itemIds, customUploads);
        if (destroyed || seq !== renderSeq) return;

        contentHost.replaceChildren();
        contentHost.append(
          el('div', {class: 'ps-el-crumb'},
            el('button', {
              type: 'button',
              class: 'ps-el-back-btn',
              onclick: () => { activeCollectionId = null; render(); },
            }, '← Saved'),
            el('span', {class: 'ps-el-crumb-title'}, col.name),
            el('span', {class: 'ps-el-count'}, String(items.length))
          )
        );
        if (items.length === 0) {
          contentHost.append(el('div', {class: 'ps-el-empty'}, 'This collection is empty. Click "+" on any element card to add it.'));
          return;
        }
        contentHost.append(el('div', {class: 'ps-el-grid'}, ...items.map(item => makeAssetCard(item, {collectionId: col.id}))));
        return;
      }

      const favIds = store.getFavourites();
      const favItems = await getElementsByIds(favIds, customUploads);
      if (destroyed || seq !== renderSeq) return;

      contentHost.replaceChildren();
      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, 'Favourites'),
          el('span', {class: 'ps-el-count'}, String(favItems.length))
        )
      );
      if (favItems.length === 0) {
        contentHost.append(el('div', {class: 'ps-el-empty'}, 'Star any element to pin it to your favourites.'));
      } else {
        contentHost.append(el('div', {class: 'ps-el-grid'}, ...favItems.map(item => makeAssetCard(item))));
      }

      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, 'Collections'),
          el('span', {class: 'ps-el-count'}, String(collections.length))
        )
      );

      const newColInput = el('input', {
        type: 'text',
        placeholder: 'New collection name…',
        'aria-label': 'New collection name',
        maxlength: 60,
      });
      const createCol = () => {
        if (store.createCollection(newColInput.value)) {
          newColInput.value = '';
          render();
        }
      };
      newColInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); createCol(); }
      });
      contentHost.append(
        el('div', {class: 'ps-el-col-create'},
          newColInput,
          el('button', {type: 'button', onclick: createCol}, 'Create')
        )
      );

      if (collections.length > 0) {
        const list = el('div', {class: 'ps-el-col-list'});
        for (const col of collections) {
          list.append(
            el('div', {class: 'ps-el-col-row'},
              el('button', {
                type: 'button',
                class: 'ps-el-col-open',
                onclick: () => { activeCollectionId = col.id; render(); },
              }, col.name),
              el('span', {class: 'ps-el-count'}, String(col.itemIds.length)),
              el('button', {
                type: 'button',
                class: 'ps-el-mini-btn',
                title: `Delete collection ${col.name}`,
                'aria-label': `Delete collection ${col.name}`,
                onclick: () => { store.deleteCollection(col.id); render(); },
              }, '×')
            )
          );
        }
        contentHost.append(list);
      }
      return;
    }

    // 4. UPLOADS VIEW
    if (activeTab === 'uploads') {
      contentHost.replaceChildren();
      const dropzone = el('button', {
        type: 'button',
        class: 'ps-el-dropzone',
        onclick: () => fileInput.click(),
      }, 'Click or drop local .svg files here');

      dropzone.addEventListener('dragover', e => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', e => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        if (e.dataTransfer?.files) handleSvgFiles(e.dataTransfer.files);
      });

      contentHost.append(
        el('div', {class: 'ps-el-section-head'},
          el('h4', {class: 'ps-el-section-title'}, 'Local SVG Uploads'),
          el('span', {class: 'ps-el-count'}, String(customUploads.length))
        ),
        dropzone
      );

      if (customUploads.length === 0) {
        contentHost.append(el('div', {class: 'ps-el-empty'}, 'Uploaded SVGs are sanitized into editable vector shapes and stored offline.'));
      } else {
        contentHost.append(
          el('div', {class: 'ps-el-grid'}, ...customUploads.map((item, idx) => makeAssetCard(item, {allowDeleteUpload: true, eager: idx < 12})))
        );
      }
    }
  }

  // Global Escape and outside click handlers for popover
  const onDocClick = e => {
    if (activePopover && !activePopover.contains(e.target)) closePopover();
  };
  const onKeyDown = e => {
    if (e.key === 'Escape') {
      if (activePopover) {
        closePopover();
        e.stopPropagation();
      } else if (activeCategoryId) {
        activeCategoryId = null;
        render();
      } else if (activeCollectionId) {
        activeCollectionId = null;
        render();
      }
    }
  };

  document.addEventListener('click', onDocClick);
  container.addEventListener('keydown', onKeyDown);

  root.replaceChildren(container);
  render();

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
    closePopover();
    observer?.disconnect();
    document.removeEventListener('click', onDocClick);
    container.removeEventListener('keydown', onKeyDown);
    if (container.parentNode === root) container.remove();
  };
}
