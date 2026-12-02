<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * A purchase may be dated as far back as its bill says (owner, 2026-12-02: "Remove 90 days limit").
 * A window stored before this is cleared, so the limit is gone wherever it was set; the owner can
 * set one again under Purchasing → Settings.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('site_settings')) {
            DB::table('site_settings')->where('key', 'purchase_backdate_max_days')->delete();
        }
    }

    public function down(): void
    {
        // The old window is not put back: nothing recorded what it was.
    }
};
