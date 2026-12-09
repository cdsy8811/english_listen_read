<?php

namespace Tests\Feature;

use App\Models\AppUser;
use App\Models\Textbook;
use Database\Seeders\RbacSeeder;
use Database\Seeders\SystemConfigSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class AppTextbookTest extends TestCase
{
    use RefreshDatabase;

    private AppUser $user;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed([RbacSeeder::class, SystemConfigSeeder::class]);

        $this->user = AppUser::create([
            'uuid' => 'au_textbook_1',
            'username' => 'bookuser',
            'nickname' => '课本用户',
            'password' => Hash::make('bookuser123456'),
            'status' => 1,
            'next_sync_seq' => 1,
        ]);
    }

    public function test_app_can_list_enabled_textbooks_only(): void
    {
        Textbook::create([
            'stage' => 'junior', 'grade' => 7, 'publisher' => '人教版',
            'title' => '人教版 七年级上册', 'semester' => '上册', 'sort' => 1, 'enabled' => 1,
        ]);
        Textbook::create([
            'stage' => 'primary', 'grade' => 4, 'publisher' => '外研版',
            'title' => '外研版 四年级下册', 'semester' => '下册', 'sort' => 2, 'enabled' => 1,
        ]);
        Textbook::create([
            'stage' => 'senior', 'grade' => 10, 'publisher' => '人教版',
            'title' => '人教版 高一上册', 'semester' => '上册', 'sort' => 3, 'enabled' => 0,
        ]);

        $headers = ['Authorization' => 'Bearer '.$this->user->createToken('app:test')->plainTextToken];

        $this->withHeaders($headers)->getJson('/api/v1/textbooks')->assertOk()
            ->assertJsonPath('code', 200)
            ->assertJsonCount(2, 'data.list')
            ->assertJsonPath('data.list.0.title', '外研版 四年级下册')
            ->assertJsonPath('data.list.0.stage_label', '小学')
            ->assertJsonPath('data.list.1.grade_label', '七年级');

        $this->withHeaders($headers)->getJson('/api/v1/textbooks?stage=junior&grade=7')->assertOk()
            ->assertJsonCount(1, 'data.list')
            ->assertJsonPath('data.list.0.publisher', '人教版');
    }

    public function test_app_can_open_textbook_detail_with_pages(): void
    {
        $textbook = Textbook::create([
            'stage' => 'junior', 'grade' => 7, 'publisher' => '外研版',
            'title' => '外研版 七年级上册', 'semester' => '上册', 'sort' => 1, 'enabled' => 1,
            'book_key' => 'wy-7-1', 'page_dir' => 'textbooks/junior/7/wy-7-1',
            'cover_path' => 'textbooks/junior/7/wy-7-1/cover.jpg',
            'pdf_path' => 'textbooks/junior/7/wy-7-1/wy-7-1.pdf',
            'page_count' => 2, 'published' => 1, 'file_bytes' => 2048,
        ]);

        foreach ([[1, 912, 1223], [2, 912, 1223]] as [$no, $w, $h]) {
            $textbook->pages()->create([
                'page_no' => $no,
                'path' => "textbooks/junior/7/wy-7-1/pages/00{$no}.jpg",
                'width' => $w, 'height' => $h, 'bytes' => 1024,
            ]);
        }

        $headers = ['Authorization' => 'Bearer '.$this->user->createToken('app:test')->plainTextToken];

        $this->withHeaders($headers)->getJson("/api/v1/textbooks/{$textbook->id}")->assertOk()
            ->assertJsonPath('code', 200)
            ->assertJsonPath('data.textbook.book_key', 'wy-7-1')
            ->assertJsonPath('data.textbook.has_content', true)
            ->assertJsonPath('data.textbook.page_count', 2)
            ->assertJsonPath('data.page_count', 2)
            ->assertJsonPath('data.pages.0.page_no', 1)
            ->assertJsonPath('data.pages.1.page_no', 2)
            ->assertJsonPath('data.textbook.pdf_url', config('app.url').'/storage/textbooks/junior/7/wy-7-1/wy-7-1.pdf');

        $this->assertStringEndsWith(
            '/storage/textbooks/junior/7/wy-7-1/pages/001.jpg',
            (string) $this->withHeaders($headers)->getJson("/api/v1/textbooks/{$textbook->id}")->json('data.pages.0.url')
        );
    }

    public function test_app_cannot_open_disabled_textbook(): void
    {
        $textbook = Textbook::create([
            'stage' => 'primary', 'grade' => 4, 'publisher' => '人教精通版',
            'title' => '人教精通版 四年级上册', 'semester' => '上册', 'sort' => 1, 'enabled' => 0,
            'page_count' => 1, 'published' => 1,
        ]);

        $headers = ['Authorization' => 'Bearer '.$this->user->createToken('app:test')->plainTextToken];

        $this->withHeaders($headers)->getJson("/api/v1/textbooks/{$textbook->id}")->assertNotFound();
    }
}
