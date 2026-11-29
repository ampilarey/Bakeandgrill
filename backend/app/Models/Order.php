<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Str;

class Order extends Model
{
    use HasFactory, SoftDeletes;

    protected $fillable = [
        'order_number',
        'tracking_token',
        'offline_id',
        'idempotency_key',
        'social_delivery_id',
        'offline_local_number',
        'type',
        'status',
        'payment_status',
        'fired_at',
        'restaurant_table_id',
        'customer_id',
        'user_id',
        'device_id',
        'shift_id',
        'ticket_name',
        'ticket_note',
        'subtotal',
        'tax_amount',
        'discount_amount',
        'total',
        'subtotal_laar',
        'tax_laar',
        'promo_discount_laar',
        'loyalty_discount_laar',
        'manual_discount_laar',
        'manual_discount_subtotal_laar',
        'manual_discount_reason',
        'manual_discount_reason_note',
        'manual_discount_approved_by',
        'gift_card_id',
        'gift_card_discount_laar',
        'referral_code',
        'referral_discount_laar',
        'referral_redemption_recorded',
        'total_laar',
        'tax_inclusive',
        'tax_rate_bp',
        'notes',
        'customer_notes',
        'cancellation_reason',
        'cancelled_at',
        'cancelled_by',
        'held_at',
        'paid_at',
        'completed_at',
        'created_at',
        'kitchen_done_at',
        'kitchen_done_by',
        'pos_received_at',
        'pos_received_by',
        'kitchen_handover_status',
        'tip_amount',
        'estimated_wait_minutes',
        // Delivery fields
        'delivery_address_line1',
        'delivery_address_line2',
        'delivery_island',
        'delivery_contact_name',
        'is_gift',
        'gift_to_name',
        'gift_to_phone',
        'gift_message',
        'delivery_contact_phone',
        'delivery_notes',
        'delivery_location_link',
        'delivery_fee',
        'delivery_fee_laar',
        'service_charge_enabled',
        'service_charge_type',
        'service_charge_rate_bp',
        'service_charge_value',
        'service_charge_amount_laar',
        'service_charge_amount',
        'service_charge_label',
        'service_charge_taxable',
        'service_charge_applied_to',
        'packaging_fee_laar',
        'small_order_fee_laar',
        'delivery_eta_at',
        'delivery_driver_id',
        'driver_assigned_at',
        'picked_up_at',
        'delivered_at',
        'pickup_slot_at',
        'unstarted_alerted_at',
        'kitchen_started_at',
        'ready_at',
        'fulfil_date',
        'proof_of_delivery_path',
        'store_id',
    ];

    // Internal alert stamps (checkout audit, 2026-09-26; late delivery reported
    // once, 2026-10-10) — not part of the order API.
    // Kitchen bookkeeping; the kitchen screen reads them through its own
    // payload, and leaving them out keeps the order JSON contract unchanged.
    protected $hidden = ['unstarted_alerted_at', 'delay_alerted_at', 'kitchen_started_at', 'ready_at', 'gift_sms_sent_at', 'unpaid_fire_reason', 'unpaid_fired_by', 'no_show'];

    protected $casts = [
        // FK integer columns — MySQL PDO returns these as strings without explicit casts
        'customer_id' => 'integer',
        'restaurant_table_id' => 'integer',
        'delivery_driver_id' => 'integer',
        'shift_id' => 'integer',
        'device_id' => 'integer',
        'user_id' => 'integer',
        'cancelled_by' => 'integer',
        // Datetimes
        'held_at' => 'datetime',
        'fired_at' => 'datetime',
        'no_show' => 'boolean',
        'paid_at' => 'datetime',
        'completed_at' => 'datetime',
        'is_gift' => 'boolean',
        'gift_sms_sent_at' => 'datetime',
        'kitchen_done_at' => 'datetime',
        'kitchen_done_by' => 'integer',
        'pos_received_at' => 'datetime',
        'pos_received_by' => 'integer',
        'cancelled_at' => 'datetime',
        'delivery_eta_at' => 'datetime',
        'driver_assigned_at' => 'datetime',
        'picked_up_at' => 'datetime',
        'delivered_at' => 'datetime',
        'pickup_slot_at' => 'datetime',
        'unstarted_alerted_at' => 'datetime',
        'kitchen_started_at' => 'datetime',
        'ready_at' => 'datetime',
        'fulfil_date' => 'date',
        // Scalars
        'tax_inclusive' => 'boolean',
        'referral_redemption_recorded' => 'boolean',
        'delivery_fee' => 'decimal:2',
        'delivery_fee_laar' => 'integer',
        'service_charge_enabled' => 'boolean',
        'service_charge_rate_bp' => 'integer',
        'service_charge_value' => 'decimal:2',
        'service_charge_amount_laar' => 'integer',
        'service_charge_amount' => 'decimal:2',
        'service_charge_taxable' => 'boolean',
        'packaging_fee_laar' => 'integer',
        'small_order_fee_laar' => 'integer',
        'tip_amount' => 'decimal:2',
        'estimated_wait_minutes' => 'integer',
    ];

    protected static function booted(): void
    {
        static::creating(function (Order $order) {
            if (empty($order->tracking_token)) {
                $order->tracking_token = Str::random(32);
            }
        });
    }

    public function items(): HasMany
    {
        return $this->hasMany(OrderItem::class);
    }

    public function payments(): HasMany
    {
        return $this->hasMany(Payment::class);
    }

    public function refunds(): HasMany
    {
        return $this->hasMany(Refund::class);
    }

    public function table(): BelongsTo
    {
        return $this->belongsTo(RestaurantTable::class, 'restaurant_table_id');
    }

    /** Prepaid dine-in: the table booking created with this order. */
    public function reservation(): HasOne
    {
        return $this->hasOne(Reservation::class, 'order_id');
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function giftCard(): BelongsTo
    {
        return $this->belongsTo(GiftCard::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function device(): BelongsTo
    {
        return $this->belongsTo(Device::class);
    }

    public function shift(): BelongsTo
    {
        return $this->belongsTo(Shift::class);
    }

    public function receipt(): HasOne
    {
        return $this->hasOne(Receipt::class);
    }

    public function deliveryDriver(): BelongsTo
    {
        return $this->belongsTo(DeliveryDriver::class, 'delivery_driver_id');
    }

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function kitchenDoneBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'kitchen_done_by');
    }

    public function manualDiscountApprover(): BelongsTo
    {
        return $this->belongsTo(User::class, 'manual_discount_approved_by');
    }

    // ── Where the order came from ─────────────────────────────────────────
    //
    // There is no `source` column, and `type` is not one: a cashier choosing
    // "Pickup" on the till produces type `online_pickup` (see
    // mapPosOrderType in apps/pos-web), so type alone counts staff tickets as
    // online orders. `user_id` is the honest signal — OrderCreationService
    // stamps the cashier on anything rung on a till, and the customer-app
    // path (OrderCreationController::storeCustomer) never sets it.
    //
    // Two definitions of this used to exist and disagreed. The POS filter
    // matched on type and swept in staff pickups and deliveries; the POS
    // label helper checked user_id but only for those two types, so a dine-in
    // order placed in the app was never recognised as one. Both now come
    // through here.

    /** True when a customer placed this themselves, not a cashier. */
    public function isCustomerPlaced(): bool
    {
        return $this->user_id === null;
    }

    /** Orders placed by a customer in the ordering app. */
    public function scopeCustomerPlaced(Builder $query): Builder
    {
        return $query->whereNull('user_id');
    }

    /** Orders a member of staff rang up on a till. */
    public function scopeStaffPlaced(Builder $query): Builder
    {
        return $query->whereNotNull('user_id');
    }
}
