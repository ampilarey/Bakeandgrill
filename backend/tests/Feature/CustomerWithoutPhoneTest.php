<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Domains\Customers\Support\NoPhone;
use App\Domains\Notifications\Contracts\SmsProviderInterface;
use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Services\BulkSmsService;
use App\Domains\Notifications\Services\SmsService;
use App\Models\Customer;
use App\Models\Role;
use App\Models\User;
use App\Services\CustomerAccountService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Mockery;
use Tests\TestCase;

/**
 * A customer with no phone (owner, 2026-12-11): made by name alone from
 * Admin, never texted, never in a campaign, and given a real number later.
 */
class CustomerWithoutPhoneTest extends TestCase
{
    use RefreshDatabase;

    private function owner(): User
    {
        $role = Role::firstOrCreate(['slug' => 'owner'], ['name' => 'Owner', 'description' => '', 'is_active' => true]);

        return User::create([
            'name' => 'Owner', 'email' => 'owner@nophone.test', 'password' => Hash::make('password'),
            'role_id' => $role->id, 'pin_hash' => Hash::make('1234'), 'is_active' => true,
        ]);
    }

    public function test_a_customer_is_made_by_name_alone_and_two_do_not_clash(): void
    {
        Sanctum::actingAs($this->owner(), ['staff']);

        $first = $this->postJson('/api/customers/quick', ['no_phone' => true, 'name' => 'Akuru Office']);
        $first->assertStatus(201)->assertJsonPath('created', true);
        $second = $this->postJson('/api/customers/quick', ['no_phone' => true, 'name' => 'Akuru Office']);
        $second->assertStatus(201);

        $a = Customer::findOrFail($first->json('customer.id'));
        $b = Customer::findOrFail($second->json('customer.id'));
        $this->assertSame(NoPhone::standIn($a->id), $a->phone);
        $this->assertTrue(NoPhone::is($a->phone));
        $this->assertNotSame($a->phone, $b->phone);
        $this->assertFalse(NoPhone::is('+9607771234'));
    }

    public function test_no_phone_needs_a_name_and_a_phone_is_still_needed_otherwise(): void
    {
        Sanctum::actingAs($this->owner(), ['staff']);

        $this->postJson('/api/customers/quick', ['no_phone' => true])->assertStatus(422)->assertJsonValidationErrors('name');
        $this->postJson('/api/customers/quick', ['name' => 'Nobody'])->assertStatus(422)->assertJsonValidationErrors('phone');
    }

    public function test_nothing_is_texted_to_a_customer_with_no_phone(): void
    {
        $provider = Mockery::mock(SmsProviderInterface::class);
        $provider->shouldNotReceive('send');
        $this->app->instance(SmsProviderInterface::class, $provider);

        $customer = NoPhone::create('Akuru Office');
        $log = app(SmsService::class)->send(new SmsMessage(
            to: $customer->phone,
            message: 'You owe MVR 100.',
            type: 'transactional',
            customerId: $customer->id,
        ));

        $this->assertSame('disabled', $log->status);
        $this->assertSame(SmsService::NO_PHONE_NOTE, $log->error_message);
    }

    public function test_with_an_email_their_messages_go_there(): void
    {
        Sanctum::actingAs($this->owner(), ['staff']);
        $id = $this->postJson('/api/customers/quick', ['no_phone' => true, 'name' => 'Akuru Office', 'email' => 'Office@Akuru.test'])
            ->assertCreated()->json('customer.id');
        $customer = Customer::findOrFail($id);
        $this->assertSame('office@akuru.test', $customer->email);

        // One customer to an email.
        $this->postJson('/api/customers/quick', ['no_phone' => true, 'name' => 'Another', 'email' => 'office@akuru.test'])
            ->assertStatus(422)->assertJsonValidationErrors('email');

        // The email copy finds them by their stand-in, with or without the customer named on the text.
        $copier = app(\App\Domains\Notifications\Services\SmsEmailCopier::class);
        $this->assertTrue($copier->canEmail('customer_credit_repayment', null, $customer->phone));
        $this->assertFalse($copier->canEmail('customer_credit_repayment', null, NoPhone::create('No Email')->phone));
    }

    public function test_a_campaign_leaves_them_out(): void
    {
        NoPhone::create('Akuru Office');
        Customer::create(['name' => 'Aisha', 'phone' => '+9607770001', 'is_active' => true]);

        $phones = app(BulkSmsService::class)->audienceQuery([])->pluck('phone')->all();

        $this->assertSame(['+9607770001'], $phones);
    }

    public function test_a_real_number_is_put_on_later(): void
    {
        $customer = NoPhone::create('Akuru Office');

        app(CustomerAccountService::class)->changePhone($customer, '7771234');

        $this->assertSame('+9607771234', $customer->fresh()->phone);
        $this->assertFalse(NoPhone::is($customer->fresh()->phone));
    }

    public function test_an_order_of_theirs_has_no_number_to_refund_or_bill_to(): void
    {
        $customer = NoPhone::create('Akuru Office');

        $this->assertNull($customer->reachablePhone());
        $this->assertSame('+9607770001', Customer::create(['name' => 'Aisha', 'phone' => '+9607770001', 'is_active' => true])->reachablePhone());

        $order = new \App\Models\Order;
        $order->setRelation('customer', $customer);
        $this->assertNull(app(\App\Domains\Finance\Services\RefundNotificationService::class)->resolveOrderContactPhone($order));
    }

    public function test_a_reminder_by_hand_says_there_is_no_phone(): void
    {
        $customer = NoPhone::create('Akuru Office');
        $customer->forceFill(['credit_balance_laar' => 5000])->save();

        $this->expectException(\Illuminate\Validation\ValidationException::class);
        app(\App\Domains\Credit\Services\CreditChaseService::class)->sendReminder($customer, $this->owner());
    }
}
