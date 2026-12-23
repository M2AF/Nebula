// Smart colour: detect the main colour families in an image and remap each family to a chosen colour, keeping
// shading and highlights. Ported unchanged from AfterGlow (src/smart-recolor.js). Pure functions, no DOM.

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function clamp(value, minimum = 0, maximum = 1) {
  return Math.max(minimum, Math.min(maximum, value));
}

export function rgbToHex(red, green, blue) {
  return `#${[red, green, blue]
    .map((value) => Math.round(clamp(Number(value) || 0, 0, 255)).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hexToRgb(value) {
  if (!HEX_COLOR.test(String(value ?? ""))) return null;
  return {
    r: Number.parseInt(value.slice(1, 3), 16),
    g: Number.parseInt(value.slice(3, 5), 16),
    b: Number.parseInt(value.slice(5, 7), 16),
  };
}

function rgbToHsl(red, green, blue) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const maximum = Math.max(r, g, b);
  const minimum = Math.min(r, g, b);
  const lightness = (maximum + minimum) / 2;
  const delta = maximum - minimum;
  if (!delta) return { h: 0, s: 0, l: lightness };
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue;
  if (maximum === r) hue = ((g - b) / delta) % 6;
  else if (maximum === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return { h: ((hue * 60) + 360) % 360, s: saturation, l: lightness };
}

function hslToRgb(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360;
  const s = clamp(saturation);
  const l = clamp(lightness);
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const section = h / 60;
  const secondary = chroma * (1 - Math.abs((section % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;
  if (section < 1) [red, green] = [chroma, secondary];
  else if (section < 2) [red, green] = [secondary, chroma];
  else if (section < 3) [green, blue] = [chroma, secondary];
  else if (section < 4) [green, blue] = [secondary, chroma];
  else if (section < 5) [red, blue] = [secondary, chroma];
  else [red, blue] = [chroma, secondary];
  const offset = l - chroma / 2;
  return {
    r: Math.round((red + offset) * 255),
    g: Math.round((green + offset) * 255),
    b: Math.round((blue + offset) * 255),
  };
}

function hueDistance(left, right) {
  const difference = Math.abs(left - right) % 360;
  return Math.min(difference, 360 - difference) / 180;
}

// A palette entry represents a material/color family, not a single RGB value.
// Hue dominates for chromatic pixels while lightness is deliberately cheap so
// highlights and shadows remain attached to the same editable swatch.
function familyDescriptor(color) {
  return rgbToHsl(color.r, color.g, color.b);
}

function familyDescriptorDistance(leftHsl, rightHsl) {
  const leftNeutral = leftHsl.s < 0.12;
  const rightNeutral = rightHsl.s < 0.12;
  const lightness = leftHsl.l - rightHsl.l;
  if (leftNeutral && rightNeutral) return lightness * lightness * 0.8;
  if (leftNeutral !== rightNeutral) {
    return 0.22 + lightness * lightness * 0.08 + Math.abs(leftHsl.s - rightHsl.s) * 0.08;
  }
  const hue = hueDistance(leftHsl.h, rightHsl.h);
  const saturation = leftHsl.s - rightHsl.s;
  return hue * hue * 0.9 + saturation * saturation * 0.08 + lightness * lightness * 0.035;
}

function familyDistance(left, right) {
  return familyDescriptorDistance(familyDescriptor(left), familyDescriptor(right));
}

export function normalizeColorMap(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((entry) => {
    const source = String(entry?.source ?? "").toLowerCase();
    const target = String(entry?.target ?? "").toLowerCase();
    if (!HEX_COLOR.test(source) || !HEX_COLOR.test(target)) return [];
    return [{
      source,
      target,
      ...(Number.isFinite(Number(entry.population))
        ? { population: clamp(Number(entry.population), 0, 1) }
        : {}),
    }];
  });
}

export function hasSmartRecolor(value, strength = 1) {
  return Number(strength) > 0 && normalizeColorMap(value).some((entry) => entry.source !== entry.target);
}

export function detectPalette(data, channels = 4, maximumColors = 4, minimumColors = 2) {
  const safeChannels = Math.max(3, Number(channels) || 4);
  const buckets = new Map();
  let totalWeight = 0;
  for (let index = 0; index + 2 < data.length; index += safeChannels) {
    const alpha = safeChannels > 3 ? data[index + 3] : 255;
    if (alpha < 32) continue;
    const weight = alpha / 255;
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    // Five-bit buckets ignore anti-alias noise while retaining small accent colors.
    const key = `${red >> 3}:${green >> 3}:${blue >> 3}`;
    const bucket = buckets.get(key) ?? { weight: 0, red: 0, green: 0, blue: 0 };
    bucket.weight += weight;
    bucket.red += red * weight;
    bucket.green += green * weight;
    bucket.blue += blue * weight;
    buckets.set(key, bucket);
    totalWeight += weight;
  }
  if (!totalWeight) return [];

  const clusters = [];
  const threshold = 0.045;
  const intermediateLimit = 20;

  function clusterColor(cluster) {
    return {
      r: cluster.red / cluster.weight,
      g: cluster.green / cluster.weight,
      b: cluster.blue / cluster.weight,
    };
  }

  function mergeInto(cluster, bucket) {
    cluster.weight += bucket.weight;
    cluster.red += bucket.red;
    cluster.green += bucket.green;
    cluster.blue += bucket.blue;
  }

  for (const bucket of [...buckets.values()].sort((left, right) => right.weight - left.weight)) {
    const color = clusterColor(bucket);
    let nearest = null;
    let distance = Number.POSITIVE_INFINITY;
    for (const cluster of clusters) {
      const nextDistance = familyDistance(color, clusterColor(cluster));
      if (nextDistance < distance) {
        nearest = cluster;
        distance = nextDistance;
      }
    }
    if (!nearest || (distance > threshold && clusters.length < intermediateLimit)) {
      clusters.push({ ...bucket });
    } else {
      mergeInto(nearest, bucket);
    }
  }

  const limit = Math.max(2, Math.min(6, Number(maximumColors) || 4));
  const minimum = Math.max(2, Math.min(limit, Number(minimumColors) || 2));
  while (clusters.length > limit) {
    clusters.sort((left, right) => left.weight - right.weight);
    const smallest = clusters.shift();
    let nearestIndex = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < clusters.length; index += 1) {
      const distance = familyDistance(clusterColor(smallest), clusterColor(clusters[index]));
      if (distance < nearestDistance) {
        nearestIndex = index;
        nearestDistance = distance;
      }
    }
    mergeInto(clusters[nearestIndex], smallest);
  }

  let meaningful = clusters
    .sort((left, right) => right.weight - left.weight)
    .filter((cluster, index) => index === 0 || cluster.weight / totalWeight >= 0.02);
  if (meaningful.length < 2) {
    const tones = [...buckets.values()].sort((left, right) => (
      familyDescriptor(clusterColor(left)).l - familyDescriptor(clusterColor(right)).l
    ));
    if (tones.length > 1) {
      let splitIndex = 1;
      let cumulative = tones[0].weight;
      while (splitIndex < tones.length - 1 && cumulative < totalWeight / 2) {
        cumulative += tones[splitIndex].weight;
        splitIndex += 1;
      }
      const combine = (items) => items.reduce((combined, item) => {
        mergeInto(combined, item);
        return combined;
      }, { weight: 0, red: 0, green: 0, blue: 0 });
      meaningful = [combine(tones.slice(0, splitIndex)), combine(tones.slice(splitIndex))]
        .filter((cluster) => cluster.weight > 0);
    }
    if (meaningful.length < 2) {
      const base = familyDescriptor(clusterColor(meaningful[0] ?? clusters[0]));
      const lightnessDelta = Math.max(0.06, Math.min(0.14, Math.min(base.l, 1 - base.l) * 0.5));
      const darker = hslToRgb(base.h, base.s, clamp(base.l - lightnessDelta));
      const lighter = hslToRgb(base.h, base.s, clamp(base.l + lightnessDelta));
      meaningful = [
        { weight: totalWeight / 2, red: darker.r * totalWeight / 2, green: darker.g * totalWeight / 2, blue: darker.b * totalWeight / 2 },
        { weight: totalWeight / 2, red: lighter.r * totalWeight / 2, green: lighter.g * totalWeight / 2, blue: lighter.b * totalWeight / 2 },
      ];
    }
  }

  // Sparse or flat artwork may not contain enough distinct material families
  // to satisfy the editor's requested number of controls. Split the strongest
  // remaining family into nearby tones so every control still maps naturally
  // back to the artwork instead of inventing an unrelated hue.
  const toneOffsets = [0.1, -0.1, 0.18, -0.18, 0.26, -0.26];
  let toneOffsetIndex = 0;
  while (meaningful.length < minimum) {
    const seedIndex = meaningful.reduce((strongestIndex, cluster, index, list) => (
      cluster.weight > list[strongestIndex].weight ? index : strongestIndex
    ), 0);
    const seed = meaningful[seedIndex];
    const base = familyDescriptor(clusterColor(seed));
    const existingSources = new Set(meaningful.map((cluster) => {
      const color = clusterColor(cluster);
      return rgbToHex(color.r, color.g, color.b);
    }));
    let generated = null;
    while (!generated && toneOffsetIndex < toneOffsets.length) {
      const tone = hslToRgb(base.h, base.s, clamp(base.l + toneOffsets[toneOffsetIndex]));
      toneOffsetIndex += 1;
      const source = rgbToHex(tone.r, tone.g, tone.b);
      if (!existingSources.has(source)) generated = tone;
    }
    if (!generated) break;

    const generatedWeight = seed.weight / 2;
    seed.weight -= generatedWeight;
    seed.red *= 0.5;
    seed.green *= 0.5;
    seed.blue *= 0.5;
    meaningful.splice(seedIndex + 1, 0, {
      weight: generatedWeight,
      red: generated.r * generatedWeight,
      green: generated.g * generatedWeight,
      blue: generated.b * generatedWeight,
    });
  }
  return meaningful.map((cluster) => {
    const color = clusterColor(cluster);
    const source = rgbToHex(color.r, color.g, color.b);
    return { source, target: source, population: cluster.weight / totalWeight };
  });
}

function remapColor(red, green, blue, source, target) {
  const pixelHsl = rgbToHsl(red, green, blue);
  const sourceHsl = rgbToHsl(source.r, source.g, source.b);
  const targetHsl = rgbToHsl(target.r, target.g, target.b);
  const lightnessDelta = pixelHsl.l - sourceHsl.l;
  const lightnessScale = lightnessDelta >= 0
    ? (1 - targetHsl.l) / Math.max(0.01, 1 - sourceHsl.l)
    : targetHsl.l / Math.max(0.01, sourceHsl.l);
  const lightness = clamp(targetHsl.l + lightnessDelta * Math.min(2, lightnessScale));
  const saturation = sourceHsl.s < 0.08
    ? targetHsl.s
    : clamp(targetHsl.s * (pixelHsl.s / Math.max(0.08, sourceHsl.s)));
  return hslToRgb(targetHsl.h, saturation, lightness);
}

export function applySmartRecolor(data, channels = 4, colorMap = [], strength = 1) {
  const mappings = normalizeColorMap(colorMap)
    .map((entry) => {
      const sourceRgb = hexToRgb(entry.source);
      return {
        ...entry,
        sourceRgb,
        sourceFamily: familyDescriptor(sourceRgb),
        targetRgb: hexToRgb(entry.target),
      };
    });
  const amount = clamp(Number(strength) || 0);
  if (!amount || !mappings.some((entry) => entry.source !== entry.target)) return data;
  const safeChannels = Math.max(3, Number(channels) || 4);
  for (let index = 0; index + 2 < data.length; index += safeChannels) {
    if (safeChannels > 3 && data[index + 3] === 0) continue;
    const original = { r: data[index], g: data[index + 1], b: data[index + 2] };
    const originalFamily = familyDescriptor(original);
    let nearest = mappings[0];
    let nearestDistance = familyDescriptorDistance(originalFamily, nearest.sourceFamily);
    for (let mapIndex = 1; mapIndex < mappings.length; mapIndex += 1) {
      const distance = familyDescriptorDistance(originalFamily, mappings[mapIndex].sourceFamily);
      if (distance < nearestDistance) {
        nearest = mappings[mapIndex];
        nearestDistance = distance;
      }
    }
    if (nearest.source === nearest.target) continue;
    const mapped = remapColor(original.r, original.g, original.b, nearest.sourceRgb, nearest.targetRgb);
    data[index] = Math.round(original.r + (mapped.r - original.r) * amount);
    data[index + 1] = Math.round(original.g + (mapped.g - original.g) * amount);
    data[index + 2] = Math.round(original.b + (mapped.b - original.b) * amount);
  }
  return data;
}
