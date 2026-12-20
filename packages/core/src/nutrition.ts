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

  /** Estimated satiety for one whole serving (1 kcal ≈ 0.4 satiety). */
  saturationFactor(): number {
    const kcal = this.carbohydrate * 4 + this.protein * 4 + this.fat * 9 + this.fiber * 2;
    return kcal * 0.4;
  }
}
