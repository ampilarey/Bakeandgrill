<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Inventory\Bills\BillNames;
use App\Http\Controllers\Controller;
use App\Models\InventoryItem;
use App\Services\AuditLogService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * An inventory item's other names (owner, 2026-12-05: a bakery sells bread crumbs as "Kundi Big").
 * The same memory the bill reader learns into (`BillNames`): typed here ahead of time, or taken
 * off when a bill taught it wrong.
 */
class InventoryNamesController extends Controller
{
    public function __construct(private readonly BillNames $names) {}

    public function index(int $itemId): JsonResponse
    {
        InventoryItem::query()->findOrFail($itemId);

        return response()->json(['names' => $this->names->namesOf($itemId)]);
    }

    public function store(Request $request, int $itemId): JsonResponse
    {
        $item = InventoryItem::query()->findOrFail($itemId);
        $data = $request->validate(['text' => ['required', 'string', 'max:255'], 'move' => ['sometimes', 'boolean']]);
        $result = $this->names->add($item, $data['text'], (bool) ($data['move'] ?? false));
        if (!$result['ok']) {
            return response()->json(['message' => $result['message'], 'held_by' => $result['held_by'] ?? null], 422);
        }
        app(AuditLogService::class)->log('inventory.name_added', 'InventoryItem', $item->id, [], ['name' => trim($data['text'])], [], $request);

        return response()->json(['names' => $this->names->namesOf($item->id)], 201);
    }

    public function destroy(Request $request, int $itemId, int $id): JsonResponse
    {
        $item = InventoryItem::query()->findOrFail($itemId);
        abort_unless($this->names->forget($item->id, $id), 404);
        app(AuditLogService::class)->log('inventory.name_removed', 'InventoryItem', $item->id, [], ['name_id' => $id], [], $request);

        return response()->json(['names' => $this->names->namesOf($item->id)]);
    }
}
