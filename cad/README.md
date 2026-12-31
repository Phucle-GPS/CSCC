# CSCC-CAD – Nối Claude với AutoCAD (dùng cá nhân)

Ra lệnh cho Claude bằng tiếng Việt để đọc và vẽ trong bản vẽ AutoCAD đang mở. Chạy trên máy bạn, không thu thập dữ liệu; nội dung bản vẽ mà Claude đọc được gửi tới Claude như mọi cuộc trò chuyện khác.

## Cần có
- Windows 10/11 64-bit, **AutoCAD bản đầy đủ** 2021 trở lên (bản LT không tự kết nối được), **Claude Desktop**.
- Internet trong lần cài đầu. Không cần quyền Administrator.

## Cài
1. **Giải nén** cả file zip ra một thư mục.
2. Thoát hẳn Claude (chuột phải biểu tượng ở khay đồng hồ → Quit). Nếu đang dùng bộ cài RDSIC, gỡ kết nối AutoCAD của nó trước.
3. Chạy `CSCC-CAD.bat`, chọn **1**. Windows có thể cảnh báo vì file không có chữ ký số.
4. Mở lại Claude.

## Dùng
1. Mở AutoCAD và một bản vẽ **đã lưu** thành `.dwg`. Lần đầu hãy thử trên **bản sao**.
2. Hỏi Claude, ví dụ: *"Liệt kê các layer trong bản vẽ"*, *"Đếm số block trụ đèn theo từng loại"*, *"Vẽ tuyến cáp nối các trụ này trên layer CAP_NGAM"*.
3. Khi Claude đang nối, dòng lệnh AutoCAD bận. Muốn vẽ tay thì bấm **Esc**; lần sau Claude tự nối lại.
4. Claude làm việc trên bản vẽ đã nối, **không tự chuyển theo tab**. Muốn đổi bản vẽ: bấm Esc ở bản vẽ cũ, rồi mở bản vẽ mới.

## Khi có lỗi
| Hiện tượng | Cách xử lý |
|---|---|
| Không rõ hỏng chỗ nào | `CSCC-CAD.bat` → **2. Kiểm tra** |
| `RECONCILE_REQUIRED` | Có lệnh chưa rõ đã vẽ xong chưa. Lưu, tắt AutoCAD → **3. Gỡ kẹt**, mở lại bản vẽ và xem lệnh cuối |
| Không điều khiển được qua COM | Đừng chạy AutoCAD bằng quyền Administrator; đóng hộp thoại đang mở |
| Lỗi với tên thư mục hoặc tên bản vẽ có dấu | Thử lưu vào đường dẫn không dấu, vd `D:\BanVe\` |

## Bên trong
- Mọi thứ nằm ở `C:\CSCC-CAD`, cộng một mục `cscc-autocad` trong cấu hình Claude (có sao lưu trước khi sửa). Không sửa registry hay cấu hình AutoCAD. Mục **4. Gỡ cài đặt** xoá hết.
- `autocad-mcp-d8d537d.zip`: engine mã nguồn mở [puran-water/autocad-mcp](https://github.com/puran-water/autocad-mcp), giấy phép **MIT** (tệp `LICENSE` bên trong), giữ nguyên bản gốc.
- `cscc_cad.py`: phần viết riêng – tự nối vào bản vẽ đang mở, đăng ký Claude, kiểm tra, gỡ kẹt.
- Claude có thể chạy AutoLISP bất kỳ trong AutoCAD: đọc kỹ lệnh trước khi bấm cho phép.
