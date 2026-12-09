<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** 课本逐页索引：App 只靠这张表就能拿到每页的 URL 与尺寸。 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('textbook_pages', function (Blueprint $table) {
            $table->id();
            $table->foreignId('textbook_id')->constrained('textbooks')->cascadeOnDelete();
            $table->unsignedInteger('page_no')->comment('从 1 开始，与文件名一致');
            $table->string('path', 500)->comment('public 磁盘下的相对路径');
            $table->unsignedInteger('width')->default(0);
            $table->unsignedInteger('height')->default(0);
            $table->unsignedInteger('bytes')->default(0);
            $table->timestamps();
            $table->softDeletes();

            $table->unique(['textbook_id', 'page_no']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('textbook_pages');
    }
};
