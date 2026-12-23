import { roundTo } from './util.js';

export interface NutritionData {
  carbohydrate: number;
  protein: number;
  fat: number;
  vitaminD: number;
  hydrogenoxide: number;
  fiber: number;
}

export class Nutrition implements NutritionData {
  carbohydrate: number;
  protein: number;
  fat: number;
  vitaminD: number;
  hydrogenoxide: number;
  fiber: number;

  constructor(init: Partial<NutritionData> = {}) {
    this.carbohydrate = init.carbohydrate ?? 293;
    this.protein = init.protein ?? 55;
    this.fat = init.fat ?? 40;
    this.vitaminD = init.vitaminD ?? 10;
    this.hydrogenoxide = init.hydrogenoxide ?? 1650;
    this.fiber = init.fiber ?? 30;
  }

  static zero(): Nutrition {
    return new Nutrition({
      carbohydrate: 0,
      protein: 0,
      fat: 0,
      vitaminD: 0,
      hydrogenoxide: 0,
      fiber: 0,
    });
  }

  static from(data: NutritionData): Nutrition {
    return new Nutrition(data);
  }

  clone(): Nutrition {
    return new Nutrition(this.toJSON());
  }

  toJSON(): NutritionData {
    return {
      carbohydrate: this.carbohydrate,
      protein: this.protein,
      fat: this.fat,
      vitaminD: this.vitaminD,
      hydrogenoxide: this.hydrogenoxide,
      fiber: this.fiber,
    };
  }

  toString(): string {
    return `[糖类:${this.carbohydrate}g,脂肪:${this.fat}g,蛋白质:${this.protein}g,维生素D:${this.vitaminD}μg,水:${this.hydrogenoxide}ml,膳食纤维:${this.fiber}g]`;
  }

  /** Estimated solid stool factor for one whole serving; 1 unit = 50 g wet stool. */
  stoolMessFactor(): number {
    const factor = (
      this.fiber * 0.08
      + this.carbohydrate * 0.0016
      + this.protein * 0.0008
      + this.fat * 0.0006
    );
    return roundTo(Math.max(0, factor), 4);
  }

  /** Estimated satiety for one whole serving (1 kcal ≈ 0.04 satiety). */
  saturationFactor(): number {
    const kcal = this.carbohydrate * 4 + this.protein * 4 + this.fat * 9 + this.fiber * 2;
    return kcal * 0.04;
  }
}

/**
 * Heuristic Bristol estimate (internal ×100 scale) for one serving.
 *
 * Water and fiber soften stool when fiber has enough water/fat to bind it;
 * excess unsupported fiber forms hard pellets, while high fat/protein pushes
 * toward harder types. Carbs have only a small effect here because most of
 * their contribution already shows up in stool mass (stoolMessFactor).
 * Vitamin D is deliberately not included: its excess adjustment stays in
 * Consumable.digest().
 */
export function estimateBristolStoolScale(nutrition: NutritionData): number {
  const water = Math.max(0, nutrition.hydrogenoxide);
  const fiber = Math.max(0, nutrition.fiber);
  const fat = Math.max(0, nutrition.fat);
  const protein = Math.max(0, nutrition.protein);
  const carbohydrate = Math.max(0, nutrition.carbohydrate);

  let score = 4.2;
  score += 0.65 * Math.tanh(water / 300);
  const supportedFiber = 3 + water / 50 + fat * 0.25;
  score += 0.45 * Math.tanh(fiber / 5);
  score -= 0.12 * Math.max(0, fiber - supportedFiber);
  score += 0.0007 * Math.min(carbohydrate, 300);
  score -= 0.012 * protein + 0.018 * fat;
  return Math.round(Math.min(7, Math.max(1, score)) * 100);
}
