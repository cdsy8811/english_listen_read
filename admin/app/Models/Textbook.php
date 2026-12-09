<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Relations\HasMany;

class Textbook extends BaseModel
{
    protected function casts(): array
    {
        return [
            'grade' => 'integer',
            'sort' => 'integer',
            'enabled' => 'integer',
            'page_count' => 'integer',
            'file_bytes' => 'integer',
            'published' => 'integer',
            'synced_at' => 'datetime',
        ];
    }

    public function pages(): HasMany
    {
        return $this->hasMany(TextbookPage::class);
    }
}
