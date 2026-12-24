// The hand-picked library. `node js/fonts/tools/build-catalog.mjs` turns this into the catalogue and manifest.
// Each line: category | Fontsource ids. The first category a family appears in is its main one.
// `bundled` families ship with the add-on and work offline from the first start.
export const curated = {
  retro: `pacifico lobster lobster-two yellowtail kaushan-script damion cookie leckerli-one oleo-script oleo-script-swash-caps
    molle playball norican grand-hotel sansita-swashed sonsie-one seaweed-script rochester mr-dafoe mrs-sheppards yesteryear
    niconne satisfy style-script berkshire-swash spicy-rice monoton limelight fascinate-inline bungee-shade rye sancreek
    ewert smokum vast-shadow shojumaru fontdiner-swanky ribeye-marrow`,
  logo: `anton bebas-neue archivo-black alfa-slab-one bowlby-one bungee bungee-inline russo-one righteous paytone-one shrikhand
    chango rammetto-one ultra holtwood-one-sc bevan rubik-mono-one climate-crisis dela-gothic-one squada-one league-gothic
    oswald league-spartan unbounded krona-one staatliches teko passion-one chunk-five calistoga cooper racing-sans-one
    carter-one modak abril-fatface oi tilt-warp peace-sans`,
  streetwear: `permanent-marker rubik-wet-paint rubik-spray-paint rubik-glitch rubik-distressed rubik-dirt rubik-80s-fade rubik-vinyl
    rock-salt sedgwick-ave-display protest-revolution protest-strike knewave covered-by-your-grace dokdo barrio
    londrina-solid londrina-shadow anton-sc six-caps notable saira-stencil caveat-brush syne slackey`,
  luxury: `cinzel cinzel-decorative playfair-display bodoni-moda cormorant-garamond italiana marcellus gilda-display forum
    tenor-sans poiret-one julius-sans-one prata gloock bigshot-one yeseva-one rozha-one dm-serif-display instrument-serif
    great-vibes alex-brush allura parisienne tangerine pinyon-script italianno monsieur-la-doulaise imperial-script`,
  modern: `inter poppins montserrat dm-sans space-grotesk manrope outfit plus-jakarta-sans raleway urbanist lexend figtree archivo
    work-sans jost josefin-sans quicksand comfortaa bricolage-grotesque roboto-condensed barlow-condensed nunito rubik lato
    open-sans roboto syncopate michroma`,
  serif: `fraunces lora merriweather libre-baskerville eb-garamond crimson-pro zilla-slab roboto-slab young-serif special-elite
    courier-prime`,
  gothic: `unifrakturcook unifrakturmaguntia pirata-one grenze-gotisch new-rocker jacquard-12 jacquard-24 jacquarda-bastarda-9
    manufacturing-consent texturina metamorphous medievalsharp uncial-antiqua creepster nosifer eater metal-mania
    germania-one fruktur`,
  gaming: `press-start-2p vt323 silkscreen pixelify-sans orbitron audiowide oxanium jersey-10 micro-5 turret-road zen-dots wallpoet
    chakra-petch black-ops-one faster-one plaster stalinist-one bruno-ace rajdhani handjet share-tech-mono`,
  cartoon: `luckiest-guy bangers chewy fredoka baloo-2 boogaloo bubblegum-sans titan-one lilita-one dynapuff cherry-bomb-one
    grandstander comic-neue mochiy-pop-one ranchers rubik-bubbles gluten irish-grover sigmar cabin-sketch
    fredericka-the-great henny-penny`,
  handwritten: `caveat dancing-script shadows-into-light indie-flower amatic-sc patrick-hand homemade-apple nanum-pen-script
    gloria-hallelujah architects-daughter kalam zeyada nothing-you-could-do reenie-beanie mr-de-haviland sacramento merienda`,
};
/** Extra categories, so a family can be found in more than one place. */
export const also = {
  script: `pacifico lobster lobster-two yellowtail kaushan-script damion cookie leckerli-one oleo-script oleo-script-swash-caps
    molle playball norican grand-hotel sansita-swashed sonsie-one seaweed-script rochester mr-dafoe mrs-sheppards yesteryear
    niconne satisfy style-script berkshire-swash great-vibes alex-brush allura parisienne tangerine pinyon-script italianno
    monsieur-la-doulaise imperial-script knewave dancing-script sacramento merienda mr-de-haviland caveat`,
  logo: `lobster pacifico oleo-script-swash-caps mr-dafoe yesteryear sonsie-one monoton black-ops-one lilita-one luckiest-guy
    titan-one sigmar unbounded syncopate michroma orbitron cinzel syne`,
  streetwear: `new-rocker pirata-one unifrakturcook manufacturing-consent metal-mania anton bebas-neue bangers rubik-bubbles mr-dafoe
    archivo-black dela-gothic-one climate-crisis unbounded`,
  luxury: `abril-fatface limelight fraunces sacramento mr-de-haviland jost`,
  retro: `righteous shrikhand abril-fatface cooper bungee-inline chango racing-sans-one carter-one special-elite londrina-shadow
    boogaloo ranchers fredericka-the-great faster-one press-start-2p rubik-80s-fade sacramento merienda bowlby-one`,
  gaming: `russo-one bungee squada-one michroma nosifer creepster rubik-glitch metal-mania teko jacquard-24`,
  cartoon: `spicy-rice modak rammetto-one chango slackey paytone-one carter-one knewave`,
  handwritten: `rock-salt permanent-marker caveat-brush covered-by-your-grace satisfy sedgwick-ave-display`,
  modern: `syne league-spartan unbounded oswald bebas-neue krona-one`,
  serif: `playfair-display cormorant-garamond bodoni-moda dm-serif-display instrument-serif gloock prata cinzel abril-fatface
    alfa-slab-one`,
};
export const bundled = `pacifico lobster yellowtail kaushan-script damion leckerli-one oleo-script-swash-caps molle sonsie-one mr-dafoe
    yesteryear monoton limelight rye anton bebas-neue archivo-black alfa-slab-one bungee righteous shrikhand abril-fatface
    permanent-marker rubik-wet-paint rock-salt cinzel playfair-display italiana great-vibes inter montserrat space-grotesk
    lora unifrakturcook pirata-one metal-mania press-start-2p orbitron audiowide luckiest-guy bangers fredoka caveat
    dancing-script special-elite`;
/** [heading, supporting, name] — shown as suggestions for either font. */
export const pairings = [
  ['mr-dafoe', 'bebas-neue', 'Ballpark'], ['yesteryear', 'oswald', 'Varsity'], ['lobster', 'montserrat', 'Diner'],
  ['pacifico', 'jost', 'Surf shop'], ['oleo-script-swash-caps', 'josefin-sans', 'Soda fountain'], ['molle', 'league-gothic', 'Road trip'],
  ['sonsie-one', 'work-sans', 'Neon sign'], ['kaushan-script', 'roboto-condensed', 'Garage'], ['yellowtail', 'archivo', 'Motel'],
  ['damion', 'lato', 'Postcard'], ['leckerli-one', 'quicksand', 'Bakery'], ['monoton', 'poiret-one', 'Night club'],
  ['limelight', 'josefin-sans', 'Art deco'], ['rye', 'special-elite', 'Saloon'], ['shrikhand', 'dm-sans', 'Seventies'],
  ['anton', 'inter', 'Headline'], ['bebas-neue', 'montserrat', 'Film poster'], ['archivo-black', 'space-grotesk', 'Studio'],
  ['alfa-slab-one', 'lora', 'Newsstand'], ['bungee', 'space-grotesk', 'City sign'], ['righteous', 'outfit', 'Arcade bar'],
  ['abril-fatface', 'lato', 'Editorial'], ['unbounded', 'manrope', 'Tech drop'], ['permanent-marker', 'barlow-condensed', 'Tag'],
  ['rubik-wet-paint', 'anton', 'Drip'], ['rock-salt', 'oswald', 'Zine'], ['cinzel', 'cormorant-garamond', 'Maison'],
  ['playfair-display', 'raleway', 'Boutique'], ['italiana', 'tenor-sans', 'Perfume'], ['bodoni-moda', 'jost', 'Runway'],
  ['great-vibes', 'cinzel', 'Wedding'], ['pinyon-script', 'marcellus', 'Invitation'], ['dm-serif-display', 'dm-sans', 'Magazine'],
  ['fraunces', 'figtree', 'Coffee'], ['unifrakturcook', 'cinzel', 'Crest'], ['pirata-one', 'oswald', 'Tattoo'],
  ['metal-mania', 'league-gothic', 'Tour shirt'], ['manufacturing-consent', 'instrument-serif', 'Broadsheet'],
  ['press-start-2p', 'vt323', '8-bit'], ['orbitron', 'rajdhani', 'Sci-fi'], ['audiowide', 'chakra-petch', 'Racing sim'],
  ['black-ops-one', 'oxanium', 'Squad'], ['luckiest-guy', 'fredoka', 'Comic'], ['bangers', 'comic-neue', 'Pow'],
  ['fredoka', 'nunito', 'Toy box'], ['titan-one', 'baloo-2', 'Kids club'], ['caveat', 'open-sans', 'Notebook'],
  ['dancing-script', 'lora', 'Letter'], ['amatic-sc', 'josefin-sans', 'Market'], ['special-elite', 'courier-prime', 'Case file'],
];
