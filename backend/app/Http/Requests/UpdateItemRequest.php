<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Http\Requests\Concerns\ValidatesScanCodes;
use App\Rules\MediaUrl;
use Illuminate\Contracts\Validation\Validator;
use Illuminate\Foundation\Http\FormRequest;

class UpdateItemRequest extends FormRequest
{
    use ValidatesScanCodes;

    public function authorize(): bool
    {
        return true;
    }

    public function withValidator(Validator $validator): void
    {
        $validator->after(fn (Validator $v) => $this->validateScanCodesWithinPayload($v));
    }

    protected function prepareForValidation(): void
    {
        if ($this->image_url === '') {
            $this->merge(['image_url' => null]);
        }
        if ($this->image_original_url === '') {
            $this->merge(['image_original_url' => null]);
        }
        if ($this->thumb_url === '') {
            $this->merge(['thumb_url' => null]);
        }
        if ($this->image_webp_url === '') {
            $this->merge(['image_webp_url' => null]);
        }
        if ($this->thumb_webp_url === '') {
            $this->merge(['thumb_webp_url' => null]);
        }

        // MySQL NOT NULL DEFAULT 0 columns: replace null with 0 so the update succeeds
        $defaults = ['sort_order' => 0, 'cost' => 0, 'tax_rate' => 0];
        foreach ($defaults as $field => $default) {
            if ($this->has($field) && $this->input($field) === null) {
                $this->merge([$field => $default]);
            }
        }
    }

    public function rules(): array
    {
        $itemId = $this->route('id');

        return $this->scanCodeRules($itemId) + [
            'category_id' => 'nullable|exists:categories,id',
            // "Also show in" — extra menu placements beside the home category.
            'extra_category_ids' => 'sometimes|array|max:20',
            'extra_category_ids.*' => 'integer|exists:categories,id',
            'name' => 'sometimes|string|max:255',
            'name_dv' => 'nullable|string|max:255',
            'card_name' => 'nullable|string|max:120',
            'card_name_dv' => 'nullable|string|max:120',
            'description' => 'nullable|string',
            'short_description' => 'nullable|string|max:140',
            'short_description_dv' => 'nullable|string|max:140',
            // sku / barcode — see scanCodeRules().
            'image_url' => ['nullable', 'string', 'max:2048', new MediaUrl],
            'image_original_url' => ['nullable', 'string', 'max:2048', new MediaUrl],
            'thumb_url' => ['nullable', 'string', 'max:2048', new MediaUrl],
            'image_webp_url' => ['nullable', 'string', 'max:2048', new MediaUrl],
            'thumb_webp_url' => ['nullable', 'string', 'max:2048', new MediaUrl],
            // The circle behind the cut-out thumbnail; null inherits the category's.
            'cutout_backdrop' => ['sometimes', 'nullable', 'array'],
            'cutout_backdrop.color' => ['nullable', 'string', 'max:9'],
            'cutout_backdrop.strength' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'base_price' => 'sometimes|numeric|min:0',
            // What a wholesale buyer pays for one (MVR), on the dish and on each size (2026-11-30).
            'wholesale_price' => 'nullable|numeric|min:0',
            'variants.*.wholesale_price' => 'nullable|numeric|min:0',
            'price_note' => 'nullable|string|max:40',
            'packaging_fee' => 'sometimes|numeric|min:0|max:500',
            'packaging_fee_mode' => 'sometimes|string|in:per_unit,per_line',
            'packaging_options' => 'sometimes|array|max:10',
            'packaging_options.*.id' => 'sometimes|nullable|integer|exists:item_packaging_options,id',
            'packaging_options.*.name' => 'required_with:packaging_options|string|max:80',
            'packaging_options.*.name_dv' => 'nullable|string|max:80',
            'packaging_options.*.fee' => 'required_with:packaging_options|numeric|min:0|max:500',
            'packaging_options.*.is_default' => 'sometimes|boolean',
            'packaging_options.*.is_active' => 'sometimes|boolean',
            'packaging_options.*.sort_order' => 'sometimes|integer|min:0',
            'has_variants' => 'sometimes|boolean',
            'cost' => 'nullable|numeric|min:0',
            'tax_rate' => 'nullable|numeric|min:0|max:100',
            'tax_code' => 'sometimes|string|in:standard_8,zero_rated,exempt,out_of_scope',
            'is_active' => 'sometimes|boolean',
            'is_available' => 'sometimes|boolean',
            'track_stock' => 'sometimes|boolean',
            'stock_quantity' => 'nullable|integer|min:0',
            'low_stock_threshold' => 'nullable|integer|min:0',
            'availability_type' => 'sometimes|string|in:always,stock_based,made_to_order,pre_order_only',
            // Order-for-tomorrow: revive existing items.allow_pre_order column.
            'allow_pre_order' => 'sometimes|boolean',
            // Per-day max for collect-tomorrow. Null/omitted = unlimited.
            'tomorrow_daily_capacity' => 'sometimes|nullable|integer|min:1',
            // Fewest units per order and notice needed, in hours. Null = none.
            'min_order_qty' => 'sometimes|nullable|integer|min:1|max:100000',
            'lead_time_hours' => 'sometimes|nullable|integer|min:0|max:8760',
            'sort_order' => 'nullable|integer',
            'modifier_ids' => 'sometimes|array',
            'modifier_ids.*' => 'integer|exists:modifiers,id',
            'menu_group_id' => 'nullable|integer|exists:menu_groups,id',
            // Channel availability
            'channel_availability' => 'sometimes|array',
            'channel_availability.*.channel' => 'required_with:channel_availability|string|in:dine_in,takeaway,online_pickup,delivery,catering',
            'channel_availability.*.is_enabled' => 'sometimes|boolean',
            'channel_availability.*.valid_from' => 'nullable|date',
            'channel_availability.*.valid_until' => 'nullable|date',
            // Variants
            'variants' => 'sometimes|array',
            'variants.*.id' => 'sometimes|nullable|integer|exists:variants,id',
            'variants.*.name' => 'required_with:variants|string|max:100',
            'variants.*.name_dv' => 'nullable|string|max:100',
            'variants.*.price' => 'required_with:variants|numeric|min:0',
            'variants.*.cost' => 'nullable|numeric|min:0',
            // variants.*.sku / variants.*.barcode — see scanCodeRules().
            'variants.*.track_stock' => 'nullable|boolean',
            'variants.*.stock_qty' => 'nullable|integer|min:0',
            'variants.*.low_stock_threshold' => 'nullable|integer|min:0',
            'variants.*.consumption_factor' => 'nullable|numeric|min:0|max:1000',
            'variants.*.is_active' => 'nullable|boolean',
            'variants.*.is_available' => 'nullable|boolean',
            'variants.*.sort_order' => 'nullable|integer',
            'is_combo' => 'sometimes|boolean',
            'show_on_signage' => 'sometimes|boolean',
            'is_signage_promoted' => 'sometimes|boolean',
            'is_featured' => 'sometimes|boolean',
            'hide_from_bestsellers' => 'sometimes|boolean',
            // Coming soon: off sale until this moment (iruali import plan, feature 8).
            'launch_at' => 'sometimes|nullable|date',
            'combo_discount_pct' => 'nullable|numeric|min:0|max:100',
            'combo_items' => 'sometimes|array',
            'combo_items.*.item_id' => 'required_with:combo_items|integer|exists:items,id',
            // Which size of a sized child (2026-09-07 audit, finding 6).
            'combo_items.*.variant_id' => 'nullable|integer|exists:variants,id',
            'combo_items.*.quantity' => 'nullable|integer|min:1|max:99',
            'combo_items.*.is_optional' => 'nullable|boolean',
            // What an optional extra costs when the customer takes it.
            'combo_items.*.surcharge' => 'nullable|numeric|min:0|max:99999',
            'platter_groups' => 'sometimes|array',
            'platter_groups.*.name' => 'required_with:platter_groups|string|max:120',
            'platter_groups.*.rule_type' => 'required_with:platter_groups|string|in:exactly,min,range',
            'platter_groups.*.min_count' => 'nullable|integer|min:0|max:99',
            'platter_groups.*.max_count' => 'nullable|integer|min:0|max:99',
            'platter_groups.*.size_counts' => 'nullable|array',
            'platter_groups.*.size_counts.*' => 'integer|min:1|max:99',
            'platter_groups.*.sort_order' => 'nullable|integer|min:0',
            'platter_groups.*.items' => 'required_with:platter_groups|array|min:1',
            'platter_groups.*.items.*.item_id' => 'required|integer|exists:items,id',
            'platter_groups.*.items.*.variant_id' => 'nullable|integer|exists:variants,id',
            'platter_groups.*.items.*.surcharge' => 'nullable|numeric|min:0',
            'platter_groups.*.items.*.sort_order' => 'nullable|integer|min:0',
            'dietary_tags' => 'sometimes|nullable|array|max:12',
            'dietary_tags.*' => 'string|max:40',
            'allergens' => 'sometimes|nullable|array|max:12',
            'allergens.*' => 'string|max:40',
            'prep_time_minutes' => 'sometimes|nullable|integer|min:0|max:480',
            'calories' => 'sometimes|nullable|integer|min:0|max:9999',
            'spice_level' => 'sometimes|nullable|string|in:none,mild,medium,hot,extra_hot',
        ];
    }
}
