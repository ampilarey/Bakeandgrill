<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class InventoryItem extends Model
{
    protected $fillable = [
        'name', 'sku', 'barcode', 'unit', 'current_stock', 'reorder_point', 'reorder_quantity',
        'lead_days', 'cover_days', 'restock_snoozed_until', 'restock_excluded',
        'unit_cost', 'last_purchase_price', 'gst_rate_bp', 'expiry_date', 'is_active', 'requestable',
        'inventory_category_id', 'preferred_supplier_id', 'storage_location', 'notes',
        'photo_path',
        // What it usually arrives as: the pack a bare quantity on a bill stands for.
        'usual_purchase_unit_id',
        // Label Hub: off for cling film, boxes and the like, so a recipe's
        // ingredient line on a pack sticker lists food only.
        'is_label_ingredient',
        'name_dv',
        // Nutrition per 100 g (kcal, fat, sat_fat, carbs, sugars, protein, salt)
        // for the sticker's nutrition panel (App\Domains\Labels\Nutrition).
        'nutrition',
    ];

    /** The item's own picture rides on every payload the model is serialised into. */
    protected $appends = ['photo_url'];

    /** Owner, 2026-09-18: a picture of the ingredient itself, not of a brand. */
    public function getPhotoUrlAttribute(): ?string
    {
        return $this->photo_path === null ? null : \Illuminate\Support\Facades\Storage::disk('public')->url($this->photo_path);
    }

    protected $casts = [
        'expiry_date' => 'date',
        'restock_snoozed_until' => 'date',
        'restock_excluded' => 'boolean',
        'is_active' => 'boolean',
        'requestable' => 'boolean',
        'is_label_ingredient' => 'boolean',
        'nutrition' => 'array',
        'current_stock' => 'float',
        'unit_cost' => 'decimal:4',
        // Owner, 2026-09-07: some items are bought with GST that comes back.
        // 800 = claimable at 8%; null = nothing to claim on this item.
        'gst_rate_bp' => 'integer',
        'reorder_point' => 'float',
        'reorder_quantity' => 'float',
        'lead_days' => 'integer',
        'cover_days' => 'integer',
    ];

    public function stockMovements(): HasMany
    {
        return $this->hasMany(StockMovement::class);
    }

    public function category(): BelongsTo
    {
        return $this->belongsTo(InventoryCategory::class, 'inventory_category_id');
    }

    public function preferredSupplier(): BelongsTo
    {
        return $this->belongsTo(Supplier::class, 'preferred_supplier_id');
    }

    /**
     * The packs this is bought in — a Tray of 30, a Case of 210.
     *
     * Smallest first, so a picker reads from the loose unit upwards rather
     * than in whatever order somebody happened to add them.
     */
    public function purchaseUnits(): HasMany
    {
        return $this->hasMany(InventoryPurchaseUnit::class)->orderBy('base_units');
    }
}
