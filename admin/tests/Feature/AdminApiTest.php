<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Database\Seeders\RbacSeeder;
use Database\Seeders\SystemConfigSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class AdminApiTest extends TestCase
{
    use RefreshDatabase;

    private array $headers;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed([RbacSeeder::class, SystemConfigSeeder::class]);

        $admin = User::create([
            'username' => 'admin',
            'nickname' => '超级管理员',
            'password' => Hash::make('admin123456'),
            'status' => 1,
        ]);
        $admin->roles()->sync([Role::where('code', 'super_admin')->value('id')]);

        $this->headers = ['Authorization' => 'Bearer '.$admin->createToken('admin:test')->plainTextToken];
    }

    public function test_admin_can_create_app_user_and_library(): void
    {
        $user = $this->withHeaders($this->headers)->postJson('/api/admin/app-users', [
            'username' => 'student1',
            'password' => 'student123456',
            'nickname' => '学生一',
            'status' => 1,
        ])->assertOk()->json('data');

        $this->withHeaders($this->headers)->getJson('/api/admin/app-users')->assertOk()
            ->assertJsonPath('data.total', 1);

        $unit = $this->withHeaders($this->headers)->postJson('/api/admin/library/units', [
            'app_user_id' => $user['id'],
            'title' => 'Unit 1',
            'publisher' => '人教版',
            'grade' => '七年级',
            'semester' => '上册',
        ])->assertOk()
            ->assertJsonPath('data.publisher', '人教版')
            ->assertJsonPath('data.grade', '七年级')
            ->assertJsonPath('data.semester', '上册')
            ->json('data');

        $this->withHeaders($this->headers)->putJson('/api/admin/library/units/'.$unit['id'], [
            'semester' => '下册',
        ])->assertOk()
            ->assertJsonPath('data.publisher', '人教版')
            ->assertJsonPath('data.grade', '七年级')
            ->assertJsonPath('data.semester', '下册');

        $this->withHeaders($this->headers)->postJson('/api/admin/library/units/'.$unit['id'].'/words', [
            'word' => 'apple',
            'translation' => '苹果',
            'sort' => 1,
        ])->assertOk();

        $this->withHeaders($this->headers)->getJson('/api/admin/library/units?publisher=人教版&grade=七年级&semester=下册')->assertOk()
            ->assertJsonPath('data.list.0.words_count', 1)
            ->assertJsonPath('data.list.0.publisher', '人教版')
            ->assertJsonPath('data.list.0.grade', '七年级')
            ->assertJsonPath('data.list.0.semester', '下册');

        $this->withHeaders($this->headers)->getJson('/api/admin/library/units?grade=八年级')->assertOk()
            ->assertJsonPath('data.total', 0);

        $this->withHeaders($this->headers)->getJson('/api/admin/dashboard')->assertOk()
            ->assertJsonPath('data.counts.app_users', 1)
            ->assertJsonPath('data.counts.words', 1);
    }

    public function test_admin_can_read_and_update_configs(): void
    {
        $this->withHeaders($this->headers)->getJson('/api/admin/system/configs')->assertOk()
            ->assertJsonStructure(['data' => ['basic', 'ai']]);

        $this->withHeaders($this->headers)->postJson('/api/admin/system/configs', [
            'items' => [['key' => 'site_name', 'value' => '橙子英语测试', 'group' => 'basic']],
        ])->assertOk();

        $this->assertDatabaseHas('system_configs', ['key' => 'site_name', 'value' => '橙子英语测试']);
    }

    public function test_admin_user_cannot_be_deleted(): void
    {
        $this->withHeaders($this->headers)->deleteJson('/api/admin/system/users/1')
            ->assertStatus(422);
    }

    public function test_admin_can_manage_textbooks(): void
    {
        $book = $this->withHeaders($this->headers)->postJson('/api/admin/textbooks', [
            'stage' => 'junior',
            'grade' => 7,
            'publisher' => '人教版',
            'title' => '人教版 七年级上册',
            'semester' => '上册',
            'sort' => 1,
            'enabled' => 1,
        ])->assertOk()
            ->assertJsonPath('data.stage_label', '初中')
            ->assertJsonPath('data.grade_label', '七年级')
            ->assertJsonPath('data.enabled', 1)
            ->json('data');

        $this->withHeaders($this->headers)->getJson('/api/admin/textbooks?stage=junior&grade=7')->assertOk()
            ->assertJsonPath('data.total', 1)
            ->assertJsonPath('data.list.0.title', '人教版 七年级上册');

        $this->withHeaders($this->headers)->putJson('/api/admin/textbooks/'.$book['id'], [
            'enabled' => 0,
            'semester' => '下册',
        ])->assertOk()
            ->assertJsonPath('data.enabled', 0)
            ->assertJsonPath('data.semester', '下册');

        $this->withHeaders($this->headers)->deleteJson('/api/admin/textbooks/'.$book['id'])->assertOk();
        $this->assertDatabaseMissing('textbooks', ['id' => $book['id'], 'deleted_at' => null]);
    }
}
