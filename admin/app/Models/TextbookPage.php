<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Relations\BelongsTo;

class TextbookPage extends BaseModel
{
    protected $table = 'textbook_pages';

    protected function casts(): array
    {
        return [
            'textbook_id' => 'integer',
            'page_no' => 'integer',
            'width' => 'integer',
            'height' => 'integer',
            'bytes' => 'integer',
        ];
    }

    public function textbook(): BelongsTo
    {
        return $this->belongsTo(Textbook::class);
    }
}
