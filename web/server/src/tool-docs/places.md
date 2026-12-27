# Finding places

Tool: `find_place`. Use it before every map (`<map>` in a widget), and when somebody asks where something is or how far apart two places are. It looks in data on this server, and no map service or search engine hears of it. Only addresses with a house number go to a public address service, in the countries that the description of the tool names.

## How to ask

- All places of a map in **one call**: `{"places": ["Central Station, Amsterdam", "Vondelpark, Amsterdam"]}`.
- Write the town behind each name, with a comma, and the region or country if there are several towns of that name: "Main Street, Springfield, Illinois". Without a town you get the best-known one, which may be the wrong one.
- `near` is for what they should be close to: a name with its town, or coordinates such as "52.38, 4.90" (after `ask_location`, for example). Each place then comes with its distance, in a straight line.
- A kind of place gives the nearest ones: "library, Amsterdam", or `{"places": ["pharmacy", "supermarket"], "near": "Vondelpark, Amsterdam"}`.
- Names are found in their own language, and often in English.

## What comes back

`[52.37893, 4.90027] Central Station (train or metro station, Amsterdam, North Holland, The Netherlands)`: put the brackets into `at` as they are.

- **"Or, if that isn't the one that's meant"**: several fit. Look at the town and the kind. If you can't tell, ask, or say which one you took.
- **"Nothing is called exactly that"**: only the closest name. Use it only if it's clearly the same thing under another name.
- **"Not there. Of that name, but somewhere else"**: almost always another place. Don't use it unless the user could mean that one.
- **"That is in …, not in …"**: there are several towns of that name, and only the streets of a smaller one are known. Check which one is meant.
- **A street**: the point is about in its middle, in the town it's listed with. Without an address service there are no house numbers, so say "on King Street", not that the pin is at number 120.

- **An address** from an address service: placed along its block by its number, so some metres off. Good enough for a pin. Sometimes only the number across the street is known, and says so: that's fine for a pin too. With "Nothing is called exactly that" it may be another street: don't use it unless it's clearly the same one, misspelt. Write it with house number, street, town and region: "120 Main Street, Springfield, Illinois".

## What isn't there

- Streets, stations, parks and buildings are only in one area of the world; the description of the tool says which. Elsewhere there are only towns, large parks, islands, lakes and rivers. So don't ask for addresses, buildings or sights elsewhere: they aren't there.
- Also in that area it doesn't have every shop, restaurant or sight. Never say that the list of the nearest ones is complete, and say that opening hours aren't known.
- No routes, travel times or traffic. Look those up on the web when somebody asks how far it is, rather than estimating them.

When something isn't found: check the spelling, add the town, try the name in the language of the place. Then search the web for its address, if you can, and look up the street and the town here. For a world-famous sight whose coordinates you're certain of, use them and say that they're roughly right. Otherwise leave the place out of the map and say so, or show only the town or district. For a list of addresses outside the area, a list or table says more than a map of guesses. Never put a guess on a map.
