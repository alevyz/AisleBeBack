// The product types, in the order they show in the list.
export const TYPES = [
  "Produce", "Bakery", "Deli & prepared", "Meat & seafood", "Dairy & eggs", "Pantry",
  "Snacks & sweets", "Drinks", "Household", "Frozen", "Other",
];

// Words used to guess an item's type from its name. The first line that matches wins,
// so longer or trickier names ("peanut butter") come before plain ones ("butter").
const WORDS = [
  ["Frozen", "frozen, ice cream, sorbet, gelato, popsicle, ice cube"],
  ["Household", "paper towel, toilet paper, soap, detergent, shampoo, conditioner, toothpaste, toothbrush, floss, mouthwash, deodorant, sunscreen, lotion, sponge, trash bag, garbage bag, compost bag, ziploc, foil, parchment paper, wax paper, plastic wrap, battery, batteries, tissue, kleenex, napkin, bleach, cleaner, wipe, razor, light bulb, laundry, bandage, band aid, vitamin, cat food, dog food, cat litter, candle"],
  ["Dairy & eggs", "ellenos, yogurt, yoghurt, skyr, cream cheese, cottage cheese, sour cream, half and half, almond milk, oat milk, soy milk, chocolate milk, goat cheese, blue cheese"],
  ["Pantry", "peanut butter, almond butter, cashew butter, nut butter, tomato sauce, tomato paste, pasta sauce, marinara, hot sauce, soy sauce, fish sauce, broth, stock, bouillon, coconut milk, canned, dried, jam, jelly, salsa, soup, baking powder, baking soda, garlic powder, onion powder, black pepper, applesauce, apple sauce, cider vinegar, wine vinegar, rice vinegar, balsamic, maple syrup, almond flour, bread crumb, breadcrumb, panko, black bean, diced tomato, crushed tomato, coconut oil, avocado oil, lemon curd, cocoa powder"],
  ["Snacks & sweets", "chip, cracker, cookie, chocolate, candy, pretzel, popcorn, granola bar, protein bar, energy bar, pistachio, almond, cashew, walnut, pecan, peanut, hazelnut, macadamia, nut, trail mix, jerky, gummy, gum, brownie, rice cake, seaweed snack, snack"],
  ["Drinks", "juice, water, soda, seltzer, coffee, espresso, tea, beer, wine, kombucha, lemonade, cider, la croix, lacroix, gatorade, tequila, vodka, whiskey, gin"],
  ["Produce", "butter lettuce, green bean, lemongrass, egg plant"],
  ["Deli & prepared", "hummus, sushi, rotisserie, prepared, deli, guacamole, sandwich, salami, prosciutto, ham, pesto, tofu, kimchi, burrito, dolma, pizza, dumpling, ravioli"],
  ["Meat & seafood", "chicken, beef, steak, pork, bacon, sausage, turkey, lamb, salmon, tuna, shrimp, prawn, fish, cod, halibut, trout, crab, scallop, clam, mussel, meatball, burger, meat"],
  ["Bakery", "bread, sourdough, bagel, baguette, tortilla, bun, roll, croissant, muffin, cake, pie, pita, naan, donut, doughnut, pastry, brioche, challah, focaccia, ciabatta, scone"],
  ["Dairy & eggs", "milk, cheese, butter, egg, cream, creamer, ghee, kefir, mozzarella, parmesan, parmigiano, cheddar, feta, gouda, brie, ricotta, burrata, gruyere"],
  ["Pantry", "pasta, spaghetti, penne, noodle, ramen, rice, bean, lentil, chickpea, garbanzo, flour, sugar, oil, vinegar, salt, spice, cinnamon, cumin, paprika, oregano, honey, syrup, cereal, granola, oatmeal, oat, quinoa, couscous, ketchup, mustard, mayo, mayonnaise, sauce, dressing, olive, caper, yeast, tahini, extract, miso, raisin, sesame seed, chia seed, pickle"],
  ["Produce", "apple, apricot, artichoke, arugula, asparagus, avocado, banana, basil, beet, berry, blackberry, blueberry, bok choy, broccoli, broccolini, brussels sprout, sprout, cabbage, cantaloupe, carrot, cauliflower, celery, chard, cherry, chive, cilantro, clementine, corn, cranberry, cucumber, date, dill, eggplant, endive, fennel, fig, fruit, garlic, ginger, grape, grapefruit, green, herb, jalapeno, jicama, kale, kiwi, leek, lemon, lettuce, lime, mandarin, mango, melon, mint, mushroom, nectarine, onion, orange, papaya, parsley, parsnip, pea, peach, pear, pepper, persimmon, pineapple, plum, pluot, pomegranate, potato, pumpkin, radicchio, radish, raspberry, romaine, rosemary, sage, salad, scallion, shallot, spinach, squash, strawberry, sweet potato, tangerine, thyme, tomato, turnip, vegetable, veggie, watermelon, yam, zucchini"],
];

// Ignores capitals, accents, punctuation and plurals: "Crèmes" and "creme" are the same.
const simple = (text) => ` ${text.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean).map((word) => (word.length < 4 ? word : word
    .replace(/(sh|ch|x|ss|o)es$/, "$1").replace(/ies$/, "y").replace(/([^s])s$/, "$1").replace(/ie$/, "y")))
  .join(" ")} `;

const RULES = WORDS.map(([type, words]) => [type, words.split(",").map(simple)]);
const known = new Map();

export function guessType(name) {
  if (!known.has(name)) {
    const text = simple(name);
    known.set(name, RULES.find(([, words]) => words.some((word) => text.includes(word)))?.[0] || "Other");
  }
  return known.get(name);
}
