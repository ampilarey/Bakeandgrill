<?php

declare(strict_types=1);

namespace App\Domains\Inventory\Bills;

use App\Models\InventoryItem;
use App\Models\PurchaseBill;
use Carbon\Carbon;
use Throwable;

/**
 * A read bill put right by typing, where it is being approved (owner, 2026-11-30: "I need to
 * check whether items, unit, shop name and everything are correctly recorded before approving").
 *
 * One fix a row. `shop STO Trading`, `date 2026-11-29`, `bill 10442`, `total 234.50`, and for a
 * numbered line: `2 qty 5`, `2 unit kg`, `2 price 45`, `2 amount 90`, `2 item sugar`,
 * `2 new Brown sugar`, `2 pack 24`, `2 brand Lily`, `2 ok`, `2 remove`. Only the bill's reading
 * changes: nothing is a purchase until it is approved.
 */
class BillFix
{
    public const HELP = '<b>How to type a fix.</b> These are only examples: nothing on your bill has changed. Use your own words and numbers, one fix a row. '
        . "The number in front is the item's number on the card: 1 for the first item, 2 for the second.\n\n"
        . "Wrong shop: <code>shop the right name</code>\n"
        . "Wrong date: <code>date 2026-11-29</code>\n"
        . "Wrong bill number: <code>bill the right number</code>\n"
        . "Item 2 is one you already have: <code>2 item its name</code>\n"
        . "Item 2 is a new item: <code>2 new its name</code>\n"
        . "Wrong quantity: <code>2 qty 5</code>\n"
        . "Wrong unit: <code>2 unit kg</code>\n"
        . "Wrong price of one: <code>2 price 45</code>\n"
        . "Wrong line total: <code>2 amount 90</code>\n"
        . "How many in one pack: <code>2 pack 24</code>\n"
        . "How many in one small pack inside a carton: <code>2 each 10</code>\n"
        . "The line is right as read: <code>2 ok</code>\n"
        . 'Take the line off: <code>2 remove</code>';

    /**
     * @return array{done: int, failed: list<string>}
     */
    public function apply(PurchaseBill $bill, string $text): array
    {
        $data = $bill->data;
        $done = 0;
        $failed = $remove = [];
        if (!is_array($data) || !is_array($data['lines'] ?? null)) {
            return ['done' => 0, 'failed' => ['This bill has not been read.']];
        }

        foreach (preg_split('/\R+/u', trim($text)) ?: [] as $row) {
            $row = trim($row);
            if ($row === '') {
                continue;
            }
            $why = $this->one($data, $row, $remove);
            if ($why === null) {
                $done++;
            } else {
                $failed[] = $why;
            }
        }

        foreach (array_unique($remove) as $i) {
            unset($data['lines'][$i]);
        }
        $data['lines'] = array_values($data['lines']);
        $data['lines_total'] = round(array_sum(array_column($data['lines'], 'amount')), 2);
        if ($done > 0) {
            // A changed figure is looked at afresh against the last purchase.
            $data['prices_ok'] = false;
            $bill->forceFill(['data' => $data])->save();
        }

        return ['done' => $done, 'failed' => $failed];
    }

    /** One row applied to $data; null when it worked, else why not. */
    private function one(array &$data, string $row, array &$remove): ?string
    {
        if (preg_match('/^(?:shop|from|supplier)\s+(.+)$/iu', $row, $m)) {
            $data['shop'] = mb_substr(trim($m[1]), 0, 255);

            return null;
        }
        if (preg_match('/^date\s+(.+)$/iu', $row, $m)) {
            try {
                $date = Carbon::parse(trim($m[1]));
            } catch (Throwable) {
                return 'That date could not be read: write it like 2026-11-29.';
            }
            if ($date->isAfter(now()->endOfDay())) {
                return 'That date is in the future.';
            }
            $data['date'] = $date->format('Y-m-d');

            return null;
        }
        if (preg_match('/^(?:bill|bill\s*no\.?|billno|invoice)\s+(.+)$/iu', $row, $m)) {
            $data['bill_no'] = mb_substr(trim($m[1]), 0, 64);

            return null;
        }
        if (preg_match('/^total\s+([\d.,]+)$/iu', $row, $m)) {
            $data['total'] = round((float) str_replace(',', '', $m[1]), 2);

            return null;
        }
        if (!preg_match('/^(\d+)\s+([a-z]+)\s*(.*)$/iu', $row, $m)) {
            return 'Not understood: "' . mb_strimwidth($row, 0, 40, '…') . '".';
        }
        $i = (int) $m[1] - 1;
        $what = mb_strtolower($m[2]);
        $value = trim($m[3]);
        if (!isset($data['lines'][$i])) {
            return 'There is no line ' . ($i + 1) . '.';
        }
        $line = &$data['lines'][$i];
        $number = is_numeric(str_replace(',', '', $value)) ? (float) str_replace(',', '', $value) : null;

        switch ($what) {
            case 'qty': case 'quantity':
                if ($number === null || $number <= 0) {
                    return 'Line ' . ($i + 1) . ': the quantity has to be a number above 0.';
                }
                $line['quantity'] = round($number, 4);
                $line['amount'] = round($line['quantity'] * $line['unit_price'], 2);
                break;
            case 'price':
                if ($number === null || $number < 0) {
                    return 'Line ' . ($i + 1) . ': the price has to be a number.';
                }
                $line['unit_price'] = round($number, 4);
                $line['amount'] = round($line['quantity'] * $line['unit_price'], 2);
                break;
            case 'amount': case 'total':
                if ($number === null || $number < 0) {
                    return 'Line ' . ($i + 1) . ': the amount has to be a number.';
                }
                $line['amount'] = round($number, 2);
                $line['unit_price'] = $line['quantity'] > 0 ? round($line['amount'] / $line['quantity'], 4) : 0.0;
                break;
            case 'unit':
                $unit = mb_substr(mb_strtolower($value), 0, 40);
                // "own" or nothing: the quantity is in the item's own unit.
                $line['unit'] = in_array($unit, ['own', '-', 'none'], true) ? '' : $unit;
                $line['pack_size'] = 0.0;
                $line['pack_ok'] = false;
                // A person said the unit: the bill's size is not put over it.
                $line['size_ok'] = true;
                break;
            case 'pack':
                if ($number === null || $number <= 0) {
                    return 'Line ' . ($i + 1) . ': say how many are in one pack, like 24.';
                }
                $line['pack_size'] = round($number, 4);
                $line['pack_ok'] = true;
                break;
            case 'each':
                if ($number === null || $number <= 0) {
                    return 'Line ' . ($i + 1) . ': say how many are in one inner pack, like 10.';
                }
                $line['each_holds'] = round($number, 4);
                break;
            case 'brand':
                $line['brand'] = mb_substr($value, 0, 120);
                break;
            case 'item':
                $found = $this->find($value);
                if (is_string($found)) {
                    return 'Line ' . ($i + 1) . ': ' . $found;
                }
                $line['item_id'] = $found;
                $line['charge'] = false;
                // Another item, another unit: its sizes are worked out afresh.
                $data['sized'] = false;
                break;
            case 'new':
                if ($value === '') {
                    return 'Line ' . ($i + 1) . ': give the new item a name.';
                }
                $line['item_id'] = null;
                $line['new_name'] = mb_substr($value, 0, 255);
                $line['unit_ok'] = false;
                $line['charge'] = false;
                break;
            case 'ok':
                break;
                // A bag the shop charged for, delivery, a fee: in the total, never on the shelf.
            case 'charge':
                $line['charge'] = true;
                $line['item_id'] = null;
                break;
            case 'stock':
                $line['charge'] = false;
                break;
            case 'remove': case 'delete':
                $remove[] = $i;

                return null;
            default:
                return 'Not understood: "' . mb_strimwidth($row, 0, 40, '…') . '".';
        }
        // A line a person has put right, or said is right, is no longer a guess.
        $line['unsure'] = false;

        return null;
    }

    /** The active inventory item a typed name means: its id, or a sentence when none or several fit. */
    private function find(string $name): int|string
    {
        $name = trim($name);
        if ($name === '') {
            return 'say which item, like "2 item sugar".';
        }
        $like = '%' . str_replace(['%', '_'], ['\%', '\_'], mb_strtolower($name)) . '%';
        $rows = InventoryItem::query()->where('is_active', true)->whereRaw('LOWER(name) LIKE ?', [$like])->orderBy('name')->limit(8)->get(['id', 'name']);
        $exact = $rows->first(fn ($r) => mb_strtolower(trim((string) $r->name)) === mb_strtolower($name));
        if ($exact !== null || $rows->count() === 1) {
            return (int) ($exact ?? $rows->first())->id;
        }
        if ($rows->isEmpty()) {
            // By one of its other names: "kundi" is Bread crumbs.
            $ids = app(BillNames::class)->itemIdsLike($name);
            $byName = InventoryItem::query()->where('is_active', true)->whereIn('id', $ids)->orderBy('name')->limit(8)->get(['id', 'name']);
            if ($byName->count() === 1) {
                return (int) $byName->first()->id;
            }
            if ($byName->count() > 1) {
                return 'several items are also called "' . $name . '": ' . $byName->pluck('name')->implode(', ') . '. Send the item\'s own name.';
            }

            return 'nothing in your inventory is called "' . $name . '". For a new item send "' . 'N new ' . $name . '".';
        }

        return 'several items fit "' . $name . '": ' . $rows->pluck('name')->implode(', ') . '. Send the whole name.';
    }
}
