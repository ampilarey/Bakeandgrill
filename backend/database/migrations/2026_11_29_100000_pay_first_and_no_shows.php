<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Owner, 2026-11-29: a pickup rung up at the till was cooked before it was paid for, and the
 * customer never came. An order keeps why it went to the kitchen unpaid and whether the customer
 * did not come; a customer keeps how many times.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            if (!Schema::hasColumn('orders', 'unpaid_fire_reason')) {
                $table->string('unpaid_fire_reason', 255)->nullable();
                $table->unsignedBigInteger('unpaid_fired_by')->nullable();
                $table->boolean('no_show')->default(false);
            }
        });
        Schema::table('customers', function (Blueprint $table) {
            if (!Schema::hasColumn('customers', 'no_show_count')) {
                $table->unsignedInteger('no_show_count')->default(0);
            }
        });
    }

    public function down(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn(['unpaid_fire_reason', 'unpaid_fired_by', 'no_show']);
        });
        Schema::table('customers', function (Blueprint $table) {
            $table->dropColumn('no_show_count');
        });
    }
};
