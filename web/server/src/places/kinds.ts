// What a place is, in plain words. In the list it stands as OpenStreetMap calls it.

const SAID: Record<string, string> = {
  aboriginal_lands: "indigenous land", aerodrome: "airport", alcohol: "liquor store", building: "building", car: "car dealer", car_parts: "car parts shop", car_repair: "garage for cars", caravan_site: "caravan site", clothes: "clothes shop",
  commercial: "commercial building", convenience: "convenience store", doctors: "doctor", doityourself: "hardware store", hardware: "hardware store", electronics: "electronics shop", farmland: "farm", farmyard: "farm", fuel: "gas station",
  furniture: "furniture shop", hairdresser: "hairdresser", industrial: "industrial area", information: "information point", isolated_dwelling: "single house", locality: "locality", mall: "shopping mall", place_of_worship: "place of worship",
  pitch: "sports field", residential: "residential area or building", retail: "shopping area", station: "train or metro station", stationery: "stationery shop", supermarket: "supermarket", terminal: "terminal", townhall: "town hall", tyres: "tyre shop",
  trade: "shop", variety_store: "discount store", water: "lake", winter_sports: "ski area", yes: "place", general: "shop", second_hand: "second-hand shop", sports: "sports shop", pet: "pet shop", wood: "forest", unclassified: "place",
};
export const sayKind = (kind: string) => SAID[kind] ?? kind.replaceAll("_", " ");

/** What people call a kind of place that they look for near somewhere. (Its own name is known without this.) */
const ASKED: Record<string, readonly string[]> = {
  airport: ["aerodrome"], station: ["station"], "train station": ["station"], "railway station": ["station"], "subway station": ["station"], "metro station": ["station"], subway: ["station"], bus: ["bus_station"], "bus station": ["bus_station"],
  shop: ["mall", "department_store", "convenience", "supermarket"], grocery: ["supermarket", "convenience"], "grocery store": ["supermarket"], groceries: ["supermarket"], drugstore: ["pharmacy", "chemist"], pharmacy: ["pharmacy", "chemist"],
  mall: ["mall"], "shopping mall": ["mall"], "shopping center": ["mall", "retail"], "hardware store": ["doityourself", "hardware"], "gas station": ["fuel"], "petrol station": ["fuel"], gas: ["fuel"], "liquor store": ["alcohol"],
  doctor: ["doctors", "clinic"], "walk in clinic": ["clinic", "doctors"], clinic: ["clinic", "doctors"], "medical center": ["clinic", "hospital"], church: ["place_of_worship"], mosque: ["place_of_worship"], temple: ["place_of_worship"], synagogue: ["place_of_worship"],
  "coffee shop": ["cafe"], coffee: ["cafe"], cafe: ["cafe"], "fast food": ["fast_food"], food: ["restaurant", "fast_food", "cafe"], pub: ["pub", "bar"], bar: ["bar", "pub"], "place to eat": ["restaurant", "fast_food", "cafe"],
  hostel: ["hostel", "guest_house"], hotel: ["hotel", "motel"], accommodation: ["hotel", "motel", "guest_house", "hostel"], campground: ["camp_site", "caravan_site"], campsite: ["camp_site", "caravan_site"], camping: ["camp_site"],
  gym: ["fitness_centre", "sports_centre"], pool: ["swimming_pool", "sports_centre"], "skating rink": ["ice_rink"], arena: ["ice_rink", "stadium"], "ski resort": ["winter_sports"], "ski area": ["winter_sports"], mountain: ["peak"], summit: ["peak"], peak: ["peak"],
  "city hall": ["townhall"], "town hall": ["townhall"], "fire station": ["fire_station"], police: ["police"], "police station": ["police"], court: ["courthouse"], "movie theater": ["cinema"], cinema: ["cinema"], "community center": ["community_centre"],
  "sports center": ["sports_centre"], "art gallery": ["gallery", "museum"], gallery: ["gallery"], playground: ["playground"], "dog park": ["dog_park"], park: ["park", "national_park"], garden: ["garden"], "botanical garden": ["garden"], sight: ["attraction", "museum", "viewpoint", "monument"], attraction: ["attraction", "museum", "zoo", "aquarium", "theme_park", "viewpoint", "monument"],
  parking: ["parking"], daycare: ["childcare", "kindergarten"], school: ["school"], university: ["university", "college"], college: ["college", "university"], beach: ["beach"], "post office": ["post_office"], "car wash": ["car_wash"], vet: ["veterinary"],
};

/** The kinds that somebody means with "libraries" or "gas station"; none when it isn't a kind. `known`: those in the list. */
export function kindsOf(text: string, known: ReadonlySet<string>): string[] {
  const t = text.toLowerCase().replace(/^(the |a |an |any |some |nearest |closest )+/, "").replace(/[\s_-]+/g, " ").replace(/theatre/g, "theater").replace(/centre/g, "center").trim();
  for (const w of [t, t.replace(/ies$/, "y"), t.replace(/(ch|sh|x|ss)es$/, "$1"), t.replace(/s$/, "")]) {
    const kinds = ASKED[w] ?? [w.replaceAll(" ", "_"), w.replaceAll(" ", "_").replace(/center$/, "centre").replace(/theater$/, "theatre")];
    const there = [...new Set(kinds)].filter((k) => known.has(k) && !NOT_ASKED.has(k));
    if (there.length) return there;
  }
  return [];
}
/** Those that everything is full of, or that nobody looks for by the kind. */
const NOT_ASKED = new Set(["street", "path", "railway", "highway", "place", "yes", "building", "unclassified", "locality", "city", "town", "village", "hamlet", "state", "country", "neighbourhood", "general", "trade"]);
