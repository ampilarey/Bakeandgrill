<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Weights and volumes that need nobody to say what they hold: a kilo is a thousand
 * grams whatever the product (owner, 2026-11-30: "many items are listed in kg but in
 * the system I use gram"). The fallback behind Inventory → Unit Conversions, so a
 * bill in kg goes onto an item counted in g without a made-up pack and without a
 * question.
 */
final class MetricUnits
{
    /** Each unit's family and how many of the family's smallest unit it holds. */
    private const UNITS = [
        'mg' => ['mass', 0.001], 'g' => ['mass', 1.0], 'kg' => ['mass', 1000.0],
        'ml' => ['volume', 1.0], 'cl' => ['volume', 10.0], 'l' => ['volume', 1000.0],
    ];

    private const ALIASES = [
        'gram' => 'g', 'grams' => 'g', 'gm' => 'g', 'gms' => 'g', 'gr' => 'g', 'grm' => 'g',
        'kilo' => 'kg', 'kilos' => 'kg', 'kgs' => 'kg', 'kilogram' => 'kg', 'kilograms' => 'kg', 'kilogramme' => 'kg',
        'milligram' => 'mg', 'milligrams' => 'mg',
        'millilitre' => 'ml', 'millilitres' => 'ml', 'milliliter' => 'ml', 'milliliters' => 'ml', 'mls' => 'ml',
        'litre' => 'l', 'litres' => 'l', 'liter' => 'l', 'liters' => 'l', 'ltr' => 'l', 'ltrs' => 'l', 'lt' => 'l', 'lts' => 'l',
    ];

    /** The unit as this class knows it ("Kgs." is "kg"), or null when it is not a weight or a volume. */
    public static function canon(?string $unit): ?string
    {
        $u = trim(mb_strtolower((string) $unit), " .\t");
        $u = self::ALIASES[$u] ?? $u;

        return isset(self::UNITS[$u]) ? $u : null;
    }

    /** How many of $to one of $from holds, or null when they are not two units of one kind. */
    public static function factor(?string $from, ?string $to): ?float
    {
        $a = self::canon($from);
        $b = self::canon($to);
        if ($a === null || $b === null || self::UNITS[$a][0] !== self::UNITS[$b][0]) {
            return null;
        }

        return self::UNITS[$a][1] / self::UNITS[$b][1];
    }

    /**
     * The everyday weights or volumes that turn into $unit, with how many of $unit one holds:
     * for an item counted in g, kg => 1000. Empty when $unit is neither.
     *
     * @return array<string, float>
     */
    public static function others(?string $unit): array
    {
        $to = self::canon($unit);
        $out = [];
        foreach (['g', 'kg', 'ml', 'l'] as $from) {
            $factor = $to === null || $from === $to ? null : self::factor($from, $to);
            if ($factor !== null) {
                $out[$from] = $factor;
            }
        }

        return $out;
    }
}
