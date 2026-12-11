<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Auth\Authenticatable;
use Illuminate\Contracts\Auth\Authenticatable as AuthenticatableContract;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\SoftDeletes;
use Laravel\Sanctum\HasApiTokens;

class Customer extends Model implements AuthenticatableContract
{
    use Authenticatable, HasApiTokens, HasFactory, SoftDeletes;

    protected $fillable = [
        'name',
        'phone',
        'email',
        'email_verified_at',
        'tin',
        'is_gst_registered',
        'billing_address',
        'date_of_birth',
        // 'password' is intentionally excluded from $fillable to prevent mass-assignment.
        // Set it explicitly: $customer->password = $plain; $customer->save();
        // The 'hashed' cast (below) handles bcrypt automatically.
        'is_profile_complete',
        'loyalty_points',
        'tier',
        'preferences',
        'preferred_language',
        'is_active',
        'is_shop',
        'last_login_at',
        'last_order_at',
        'sms_opt_out',
        'sms_opt_out_at',
        'sms_opt_out_source',
        'message_prefs',
        'internal_notes',
        // Delivery address fields
        'delivery_address',
        'delivery_area',
        'delivery_building',
        'delivery_floor',
        'delivery_notes',
        'credit_enabled',
        'credit_approved_by',
        'credit_approved_at',
        'credit_limit_laar',
        'credit_balance_laar',
        'credit_status',
        'credit_notes',
        'credit_payment_terms_days',
        'credit_reminder_sms',
        'credit_statement_token',
        'credit_settle_from_wallet',
        'wallet_first',
    ];

    /**
     * Hide staff-only / sensitive fields from any `toArray()` / `toJson()`
     * serialization. Customer-facing endpoints should be receiving DTOs
     * anyway, but this is a belt-and-braces defense — accidentally
     * returning a Customer model from a customer-scoped controller should
     * never leak `internal_notes` (staff-written) or `sms_opt_out_at`
     * (audit metadata).
     */
    protected $hidden = [
        'password',
        // A wholesale shop's record (owner, 2026-11-30): staff screens say so explicitly.
        'is_shop',
        // Staff only (owner, 2026-11-29): how many orders they did not come for.
        'no_show_count',
        'internal_notes',
        'sms_opt_out_at',
        'credit_notes',
        'email_verified_at',
        'message_prefs',
        // Guest numbers (GuestNumbers): staff and the customer's own endpoints say so explicitly.
        'phone_unverified',
        'phone_verified_at',
        'unverified_phone',
        'set_aside_at',
        'set_aside_for_customer_id',
    ];

    protected $casts = [
        'password' => 'hashed',
        'is_profile_complete' => 'boolean',
        'loyalty_points' => 'integer',
        'is_active' => 'boolean',
        'is_shop' => 'boolean',
        'last_login_at' => 'datetime',
        'last_order_at' => 'datetime',
        'date_of_birth' => 'date',
        'preferences' => 'array',
        'sms_opt_out' => 'boolean',
        'sms_opt_out_at' => 'datetime',
        'email_verified_at' => 'datetime',
        'message_prefs' => 'array',
        'is_gst_registered' => 'boolean',
        'credit_enabled' => 'boolean',
        'credit_approved_at' => 'datetime',
        'credit_limit_laar' => 'integer',
        'credit_balance_laar' => 'integer',
        'credit_payment_terms_days' => 'integer',
        'credit_reminder_sms' => 'boolean',
        'credit_settle_from_wallet' => 'boolean',
        'wallet_first' => 'boolean',
        'phone_unverified' => 'boolean',
        'phone_verified_at' => 'datetime',
        'set_aside_at' => 'datetime',
        'set_aside_for_customer_id' => 'integer',
    ];

    protected static function booted(): void
    {
        // A proven email stops being proven when it changes (iruali import plan, feature 2).
        static::saving(function (Customer $customer): void {
            if ($customer->isDirty('email') && !$customer->isDirty('email_verified_at')) {
                $customer->email_verified_at = null;
            }
        });
    }

    /** Asks to be erased. An owner completes the latest pending one. */
    public function erasureRequests(): HasMany
    {
        return $this->hasMany(CustomerErasureRequest::class);
    }

    /** Google, Facebook and Apple sign-ins linked to this customer (iruali import plan, feature 1). */
    public function socialAccounts(): HasMany
    {
        return $this->hasMany(CustomerSocialAccount::class);
    }

    /** The email was proven with a code and has not changed since. */
    public function hasVerifiedEmail(): bool
    {
        return $this->email !== null && $this->email !== '' && $this->email_verified_at !== null;
    }

    protected $attributes = [
        'credit_enabled' => false,
        'credit_limit_laar' => 0,
        'credit_balance_laar' => 0,
        'credit_status' => 'blocked',
        'credit_payment_terms_days' => 30,
        'credit_reminder_sms' => true,
    ];

    public function orders(): HasMany
    {
        return $this->hasMany(Order::class);
    }

    public function paidOrders(): HasMany
    {
        return $this->hasMany(Order::class)->whereNotNull('paid_at')
            ->whereNotIn('status', ['cancelled', 'refunded', 'partially_refunded']);
    }

    public function tags(): BelongsToMany
    {
        return $this->belongsToMany(CustomerTag::class, 'customer_tag_assignments')
            ->withTimestamps()
            ->withPivot(['assigned_by']);
    }

    public function followUpNotes(): HasMany
    {
        return $this->hasMany(CustomerFollowUpNote::class);
    }

    public function reviews(): HasMany
    {
        return $this->hasMany(Review::class);
    }

    public function referralCodes(): HasMany
    {
        return $this->hasMany(ReferralCode::class);
    }

    public function receipts(): HasMany
    {
        return $this->hasMany(Receipt::class);
    }

    public function smsPromotions(): HasMany
    {
        return $this->hasMany(SmsPromotionRecipient::class);
    }

    public function loyaltyAccount(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(LoyaltyAccount::class);
    }

    public function creditApprovedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'credit_approved_by');
    }

    /**
     * The number a text or a bill can go to: null for a customer with no
     * phone, whose `phone` holds a stand-in (NoPhone).
     */
    public function reachablePhone(): ?string
    {
        $phone = trim((string) $this->phone);

        return $phone === '' || \App\Domains\Customers\Support\NoPhone::is($phone) ? null : $phone;
    }

    /**
     * People who buy from us: every customer screen, count, search and marketing list reads
     * through this, so a record that is only a wholesale shop is left out (owner, 2026-11-30).
     * Money sums and anything that works on one known record do not use it.
     */
    public function scopePeople(\Illuminate\Database\Eloquent\Builder $query): \Illuminate\Database\Eloquent\Builder
    {
        return $query->where($query->qualifyColumn('is_shop'), false);
    }

    public function tradeAccount(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(TradeAccount::class);
    }

    public function creditLedger(): HasMany
    {
        return $this->hasMany(CustomerCreditLedger::class);
    }

    public function depositAccount(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(CustomerDepositAccount::class);
    }

    public function depositLedger(): HasMany
    {
        return $this->hasMany(CustomerDepositLedger::class);
    }

    public function getDepositBalanceLaarAttribute(): int
    {
        return (int) ($this->depositAccount?->balance_laar ?? 0);
    }

    public function getDepositStatusAttribute(): string
    {
        return $this->depositAccount?->status ?? 'active';
    }

    public function addresses(): HasMany
    {
        return $this->hasMany(CustomerAddress::class);
    }

    public function smsLogs(): HasMany
    {
        return $this->hasMany(SmsLog::class);
    }

    /**
     * Bring back a soft-deleted customer after OTP proves phone ownership.
     * Admin delete is a soft-delete that keeps name/password/profile flags —
     * re-registration must feel like a fresh signup (complete-profile again).
     */
    public function restoreForReregistration(): void
    {
        $this->restore();

        // password is not fillable — set directly (hashed cast leaves null alone).
        $this->password = null;
        $this->forceFill([
            'is_active' => true,
            'is_profile_complete' => false,
            'name' => null,
            'email' => null,
        ])->save();

        $this->tokens()->delete();
    }
}
