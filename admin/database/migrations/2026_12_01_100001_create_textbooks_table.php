<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('textbooks', function (Blueprint $table) {
            $table->id();
            $table->string('stage', 16)->default('primary')->comment('primary / junior / senior');
            $table->unsignedTinyInteger('grade')->default(3)->comment('3-12：三年级至高三');
            $table->string('publisher', 64)->default('')->comment('出版社 / 教材版本');
            $table->string('title', 128)->comment('展示名称，如 人教版 七年级上册');
            $table->string('semester', 16)->default('上册')->comment('上册 / 下册 / 全一册');
            $table->string('cover', 500)->default('');
            $table->integer('sort')->default(0);
            $table->tinyInteger('enabled')->default(1);
            $table->timestamps();
            $table->softDeletes();
            $table->index(['stage', 'grade', 'enabled']);
            $table->index('title');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('textbooks');
    }
};
