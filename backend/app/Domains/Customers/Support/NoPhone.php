<?php

declare(strict_types=1);

namespace App\Domains\Customers\Support;

use App\Models\Customer;
use Illuminate\Support\Str;

/**
 * A customer with no phone number (owner, 2026-12-11: "Can we add customer
 * without mobile number?"): an office or a person who buys on credit and has
 * no mobile. `customers.phone` stays required and unique, as sign-in, search
 * and every text are built on it, so such a customer keeps a stand-in there
 * that reads as what it is on any screen: "No phone (12)". Nothing is texted
 * to it (SmsService), no campaign lists it, and a real number is put on from
 * the customer's card (Change Phone Number).
 */
final class NoPhone
{
    public const PREFIX = 'No phone (';

    public static function is(?string $phone): bool
    {
        return $phone !== null && str_starts_with($phone, self::PREFIX);
    }

    public static function standIn(int $customerId): string
    {
        return self::PREFIX . $customerId . ')';
    }

    /** A new customer known by name alone, with an email when they have one. */
    public static function create(string $name, ?string $email = null): Customer
    {
        $customer = Customer::create([
            'phone' => self::PREFIX . 'new ' . Str::lower(Str::random(12)) . ')',
            'name' => $name,
            'email' => $email,
            'loyalty_points' => 0,
            'tier' => 'bronze',
            'is_active' => true,
        ]);
        $customer->update(['phone' => self::standIn((int) $customer->id)]);

        return $customer;
    }
}
