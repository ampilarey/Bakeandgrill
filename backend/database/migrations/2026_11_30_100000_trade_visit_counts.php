<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Wholesale audit, 2026-11-30 (owner: goods now sit on a shop's shelf for weeks). A count at a
 * visit may leave pieces at the shop: they are carried onto a new delivery, which keeps where it
 * came from and when the goods first went out.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('trade_deliveries', function (Blueprint $table) {
            if (!Schema::hasColumn('trade_deliveries', 'carried_from_id')) {
                $table->unsignedBigInteger('carried_from_id')->nullable()->index();
                $table->dateTime('first_sent_at')->nullable();
            }
        });
        Schema::table('trade_delivery_lines', function (Blueprint $table) {
            if (!Schema::hasColumn('trade_delivery_lines', 'qty_carried')) {
                $table->unsignedInteger('qty_carried')->default(0);
            }
        });
    }

    public function down(): void
    {
        Schema::table('trade_deliveries', function (Blueprint $table) {
            $table->dropColumn(['carried_from_id', 'first_sent_at']);
        });
        Schema::table('trade_delivery_lines', function (Blueprint $table) {
            $table->dropColumn('qty_carried');
        });
    }
};
